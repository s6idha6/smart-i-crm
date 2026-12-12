/**
 * SMART I INFRATECH SOLUTIONS - GOOGLE DRIVE & SHEETS CRM BACKEND
 * 
 * INSTRUCTIONS:
 * 1. Open Google Drive (https://drive.google.com).
 * 2. Click "+ New" -> "More" -> "Google Apps Script".
 * 3. Delete any default code, paste this entire script, and save as "Smart I CRM Backend".
 * 4. Click "Deploy" -> "New deployment".
 * 5. Select type: "Web app".
 *    - Description: "Smart I CRM API"
 *    - Execute as: "Me" (your email)
 *    - Who has access: "Anyone" (allows your 3 partners from mobile browsers to sync data securely)
 * 6. Click "Deploy", authorize permissions, and COPY the Web App URL (ends with /exec).
 * 7. Paste that URL into the CRM's config.js (driveUrl) so every partner's phone/laptop uses the same database.
 *    Each partner signs in with their own CRM username + PIN; the backend checks it against the "Partners" sheet.
 *    (API_SECURITY_KEY below is an optional admin master key; leave it as the placeholder to disable.)
 * 8. After editing this script later: Deploy -> Manage deployments -> Edit -> New version -> Deploy.
 */

// Secret token between your CRM and Google Drive. Enter the SAME key in the CRM
// (Google Drive Cloud Sync settings). Optional: instead of editing this line you can
// set a Script Property named API_SECURITY_KEY (Project Settings -> Script properties).
const API_SECURITY_KEY = "PUT_YOUR_SECRET_KEY_HERE";
// Fields that must stay text even if Sheets turns them into numbers
const STRING_FIELDS = ["paymentRef", "clientGstin", "phone", "referrerPhone", "pin", "empCode", "refNum", "username"];
const FOLDER_NAME = "Smart I CRM Site Photos";

function doGet(e) {
  return handleRequest(e);
}

function doPost(e) {
  return handleRequest(e);
}

const DEFAULT_PARTNER = { id: "P01", name: "Sridhar", username: "sridhar", pin: "1234", role: "Primary Partner / Administrator", isPrimary: true, status: "Active", lastLogin: "" };
const DATA_KINDS = { lead: "Leads", quotation: "Quotations", employee: "Employees" };

function handleRequest(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000); // Prevent concurrent write collisions between partners

  try {
    let payload = {};
    if (e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    } else if (e.parameter) {
      payload = e.parameter;
    }

    const action = payload.action || "GET_ALL_DATA";
    if (action === "PING") {
      return responseJSON({ status: "success", message: "Smart I CRM backend is online." });
    }

    const ss = getOrCreateSpreadsheet();
    const user = authenticate(ss, payload);
    if (!user) {
      return responseJSON({ status: "error", code: "AUTH", message: "Invalid username or PIN" });
    }
    if (user.locked) {
      return responseJSON({ status: "error", code: "LOCKED", message: "Too many wrong attempts. Try again in 10 minutes." });
    }

    switch (action) {
      case "LOGIN":
        return responseJSON({ status: "success", partner: user.partner });

      case "GET_ALL_DATA":
        return responseJSON(Object.assign({ status: "success" }, getAllData(ss, user)));

      case "SYNC_ALL_DATA": {
        // Upsert only what this device changed; deleted records are never resurrected.
        const d = payload.data || {};
        const leadsIn = d.leads || [];
        leadsIn.forEach(l => {
          if (l.images && l.images.length > 0) {
            l.images = saveImagesToDriveFolder(l.images, l.customerName || "Client");
          }
        });
        bulkUpsert(ss, "Leads", leadsIn, "id");
        bulkUpsert(ss, "Quotations", d.quotations || [], "id");
        bulkUpsert(ss, "Employees", d.employees || [], "id");
        bulkUpsert(ss, "AuditLogs", d.auditLogs || [], "id");
        if (user.isPrimary) {
          if (d.companyInfo) saveSetting(ss, "companyInfo", d.companyInfo);
          if (Array.isArray(d.partners) && d.partners.some(p => p && p.isPrimary)) {
            clearAndReplaceRecords(ss, "Partners", d.partners);
          }
        }
        return responseJSON(Object.assign({ status: "success" }, getAllData(ss, user)));
      }

      case "DELETE_RECORD": {
        // Admin only. Records are archived (hidden everywhere), never silently lost.
        if (!user.isPrimary) return responseJSON({ status: "error", message: "Only the Primary Admin can delete." });
        const items = payload.items || (payload.kind ? [{ kind: payload.kind, id: payload.id }] : []);
        items.forEach(it => markDeleted(ss, DATA_KINDS[it.kind], it.id, user.partner.name));
        return responseJSON({ status: "success", deleted: items.length });
      }

      case "SAVE_LEAD":
        const lead = payload.lead;
        if (lead.images && lead.images.length > 0) {
          lead.images = saveImagesToDriveFolder(lead.images, lead.customerName);
        }
        upsertRecord(ss, "Leads", lead, "id");
        return responseJSON({ status: "success", lead: lead });

      case "SAVE_QUOTATION":
        upsertRecord(ss, "Quotations", payload.quotation, "id");
        return responseJSON({ status: "success", quotation: payload.quotation });

      case "ADD_AUDIT":
        appendRecord(ss, "AuditLogs", payload.audit);
        return responseJSON({ status: "success" });

      case "UPDATE_PARTNERS":
        if (!user.isPrimary) return responseJSON({ status: "error", message: "Only the Primary Admin can change partners." });
        if (Array.isArray(payload.partners) && payload.partners.some(p => p && p.isPrimary)) {
          clearAndReplaceRecords(ss, "Partners", payload.partners);
        }
        return responseJSON({ status: "success" });

      default:
        return responseJSON({ status: "error", message: "Unknown action: " + action });
    }
  } catch (err) {
    return responseJSON({ status: "error", message: err.toString() });
  } finally {
    lock.releaseLock();
  }
}

// ---- Authentication: username + PIN from the Partners sheet (or optional master key) ----
function authenticate(ss, payload) {
  const masterKey = PropertiesService.getScriptProperties().getProperty("API_SECURITY_KEY") || API_SECURITY_KEY;
  if (payload.securityKey && masterKey && masterKey.indexOf("PUT_YOUR") !== 0 && payload.securityKey === masterKey) {
    return { isPrimary: true, partner: { name: "Admin Key", username: "admin-key", isPrimary: true } };
  }
  const a = payload.auth;
  if (!a || !a.username || a.pin === undefined || a.pin === "") return null;

  const uname = String(a.username).trim().toLowerCase().replace(/^@/, "");
  const cache = CacheService.getScriptCache();
  const failKey = "fail_" + uname.replace(/[^a-z0-9]/g, "_");
  if (Number(cache.get(failKey) || 0) >= 8) return { locked: true };

  let partners = getSheetRecords(ss, "Partners");
  if (!partners.length) {
    appendRecord(ss, "Partners", DEFAULT_PARTNER);
    partners = [Object.assign({}, DEFAULT_PARTNER)];
  }
  const match = partners.find(p =>
    (String(p.username).toLowerCase() === uname || String(p.name).toLowerCase() === uname) &&
    String(p.pin) === String(a.pin).trim() && String(p.status || "Active") !== "Disabled");
  if (!match) {
    cache.put(failKey, String(Number(cache.get(failKey) || 0) + 1), 600);
    return null;
  }
  cache.remove(failKey);
  const isPrimary = match.isPrimary === true || String(match.isPrimary).toUpperCase() === "TRUE";
  match.isPrimary = isPrimary;
  match.pin = String(match.pin);
  return { isPrimary: isPrimary, partner: match };
}

function markDeleted(ss, sheetName, id, by) {
  if (!sheetName) return;
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  ["_deleted", "_deletedBy"].forEach(h => {
    if (headers.indexOf(h) < 0) { sheet.getRange(1, headers.length + 1).setValue(h).setFontWeight("bold"); headers.push(h); }
  });
  const idIdx = headers.indexOf("id"), delIdx = headers.indexOf("_deleted"), byIdx = headers.indexOf("_deletedBy");
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][idIdx]) === String(id)) {
      sheet.getRange(i + 1, delIdx + 1).setValue("TRUE");
      sheet.getRange(i + 1, byIdx + 1).setValue(by + " @ " + new Date().toISOString());
      return;
    }
  }
}

// Helper: Response formatting with CORS headers
function responseJSON(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

// Get or initialize Spreadsheet
function getOrCreateSpreadsheet() {
  const files = DriveApp.getFilesByName("Smart I Infratech Solutions - CRM Database");
  let ss;
  if (files.hasNext()) {
    ss = SpreadsheetApp.open(files.next());
  } else {
    ss = SpreadsheetApp.create("Smart I Infratech Solutions - CRM Database");
    setupSheet(ss, "Leads", ["id", "customerName", "phone", "location", "vertical", "dealValue", "status", "addedBy", "createdAt", "nextFollowUpDate", "isReferral", "referrerName", "referrerPhone", "notes", "followUpHistory", "images", "closedBy", "closedDate", "finalValue", "closingRemarks"]);
    setupSheet(ss, "Quotations", ["id", "refNum", "leadId", "customerName", "phone", "location", "vertical", "date", "validity", "createdBy", "status", "subtotal", "gstPercent", "gstAmount", "discount", "grandTotal", "items", "terms"]);
    setupSheet(ss, "AuditLogs", ["id", "time", "partner", "role", "action", "details"]);
    setupSheet(ss, "Partners", ["id", "name", "username", "pin", "role", "isPrimary", "status", "lastLogin"]);
  }
  ensureSheets(ss);
  return ss;
}

// Adds sheets introduced in later versions (safe to run on an existing database)
function ensureSheets(ss) {
  setupSheet(ss, "Employees", ["id", "empCode", "name", "dept", "role", "phone", "email", "joinDate", "salary", "status", "address", "addedBy"]);
  setupSheet(ss, "Settings", ["key", "value"]);
}

function splitDeleted(records) {
  const live = [], deletedIds = [];
  records.forEach(r => {
    if (r._deleted === true || String(r._deleted).toUpperCase() === "TRUE") deletedIds.push(String(r.id));
    else live.push(r);
  });
  return { live: live, deletedIds: deletedIds };
}

function getAllData(ss, user) {
  const L = splitDeleted(getSheetRecords(ss, "Leads"));
  const Q = splitDeleted(getSheetRecords(ss, "Quotations"));
  const E = splitDeleted(getSheetRecords(ss, "Employees"));
  let partners = getSheetRecords(ss, "Partners");
  if (!user.isPrimary) {
    // Non-admins get names/roles for dropdowns, and only their own PIN
    partners = partners.map(p => {
      const mine = String(p.username).toLowerCase() === String(user.partner.username).toLowerCase();
      return Object.assign({}, p, { pin: mine ? p.pin : "" });
    });
  }
  return {
    leads: L.live, quotations: Q.live, employees: E.live,
    deletedIds: { leads: L.deletedIds, quotations: Q.deletedIds, employees: E.deletedIds },
    auditLogs: getSheetRecords(ss, "AuditLogs"),
    partners: partners,
    settings: { companyInfo: getSetting(ss, "companyInfo") }
  };
}

function saveSetting(ss, key, value) {
  const sheet = ss.getSheetByName("Settings");
  const rows = sheet.getDataRange().getValues();
  const json = JSON.stringify(value);
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0] === key) { sheet.getRange(i + 1, 2).setValue(json); return; }
  }
  sheet.appendRow([key, json]);
}

function getSetting(ss, key) {
  const sheet = ss.getSheetByName("Settings");
  if (!sheet) return null;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][0] === key) { try { return JSON.parse(rows[i][1]); } catch (e) { return null; } }
  }
  return null;
}

// Fast bulk upsert: one read + one write per sheet
function bulkUpsert(ss, sheetName, records, keyField) {
  if (!records || !records.length) return;
  const sheet = ss.getSheetByName(sheetName);
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  // Add a column for any field the CRM sends that the sheet does not have yet
  // (e.g. docType, paymentStatus, paidAmount) so nothing is lost on pull.
  records.forEach(rec => Object.keys(rec).forEach(k => {
    if (headers.indexOf(k) < 0) { headers.push(k); rows.forEach((r, i) => { if (i > 0) r.push(""); }); }
  }));
  const width = headers.length;
  rows.forEach(r => { while (r.length < width) r.push(""); });
  const keyIdx = headers.indexOf(keyField);
  const delIdx = headers.indexOf("_deleted");
  const index = {};
  for (let i = 1; i < rows.length; i++) index[String(rows[i][keyIdx])] = i;
  records.forEach(rec => {
    const existing = index[String(rec[keyField])];
    if (existing !== undefined && delIdx >= 0 && String(rows[existing][delIdx]).toUpperCase() === "TRUE") return; // archived by admin
    const rowData = headers.map(h => {
      const v = rec[h];
      if (v === undefined || v === null) return "";
      return (typeof v === "object") ? JSON.stringify(v) : v;
    });
    const k = String(rec[keyField]);
    if (index[k] !== undefined) rows[index[k]] = rowData;
    else { rows.push(rowData); index[k] = rows.length - 1; }
  });
  sheet.getRange(1, 1, rows.length, width).setValues(rows);
  sheet.getRange(1, 1, 1, width).setFontWeight("bold");
}

function setupSheet(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight("bold").setBackground("#e0e7ff");
  }
  return sheet;
}

// Save Photos to Google Drive Folder & return permanent Drive links
function saveImagesToDriveFolder(imagesArray, clientName) {
  let folder;
  const folders = DriveApp.getFoldersByName(FOLDER_NAME);
  if (folders.hasNext()) {
    folder = folders.next();
  } else {
    folder = DriveApp.createFolder(FOLDER_NAME);
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }

  const driveUrls = [];
  imagesArray.forEach((imgData, idx) => {
    if (typeof imgData === "string" && imgData.startsWith("data:image")) {
      const mimeType = imgData.substring(imgData.indexOf(":") + 1, imgData.indexOf(";"));
      const base64 = imgData.substring(imgData.indexOf(",") + 1);
      const decoded = Utilities.base64Decode(base64);
      const filename = `${clientName.replace(/[^a-zA-Z0-9]/g, "_")}_SitePhoto_${Date.now()}_${idx+1}.jpg`;
      const blob = Utilities.newBlob(decoded, mimeType, filename);
      const file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      driveUrls.push(`https://drive.google.com/thumbnail?id=${file.getId()}&sz=w800`);
    } else {
      driveUrls.push(imgData); // Already a URL
    }
  });

  return driveUrls;
}

// Get Sheet rows as JSON objects
function getSheetRecords(ss, sheetName) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];
  const rows = sheet.getDataRange().getValues();
  if (rows.length <= 1) return [];

  const headers = rows[0];
  const results = [];

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const obj = {};
    headers.forEach((h, colIdx) => {
      let val = row[colIdx];
      if (val instanceof Date) val = Utilities.formatDate(val, Session.getScriptTimeZone(), "yyyy-MM-dd");
      if (STRING_FIELDS.indexOf(h) >= 0 && val !== "") val = String(val);
      // Parse JSON fields
      if (typeof val === "string" && (val.startsWith("[") || val.startsWith("{"))) {
        try { val = JSON.parse(val); } catch (e) {}
      }
      obj[h] = val;
    });
    results.push(obj);
  }
  return results;
}

// Upsert (Insert or Update) by Key ID
function upsertRecord(ss, sheetName, record, keyField) {
  const sheet = ss.getSheetByName(sheetName);
  const rows = sheet.getDataRange().getValues();
  const headers = rows[0];
  const keyIdx = headers.indexOf(keyField);

  let existingRow = -1;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i][keyIdx] == record[keyField]) {
      existingRow = i + 1;
      break;
    }
  }

  const rowData = headers.map(h => {
    let val = record[h];
    if (typeof val === "object") return JSON.stringify(val);
    return val !== undefined ? val : "";
  });

  if (existingRow > 0) {
    sheet.getRange(existingRow, 1, 1, rowData.length).setValues([rowData]);
  } else {
    sheet.appendRow(rowData);
  }
}

function appendRecord(ss, sheetName, record) {
  const sheet = ss.getSheetByName(sheetName);
  const headers = sheet.getDataRange().getValues()[0];
  const rowData = headers.map(h => {
    let val = record[h];
    if (typeof val === "object") return JSON.stringify(val);
    return val !== undefined ? val : "";
  });
  sheet.appendRow(rowData);
}

function clearAndReplaceRecords(ss, sheetName, list) {
  const sheet = ss.getSheetByName(sheetName);
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  sheet.clearContents();
  sheet.appendRow(headers);
  list.forEach(item => {
    appendRecord(ss, sheetName, item);
  });
}
