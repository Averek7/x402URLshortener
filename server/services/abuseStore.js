const fs = require("fs");
const path = require("path");

function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function readJsonLines(filePath) {
  if (!fs.existsSync(filePath)) return [];

  return fs
    .readFileSync(filePath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function createAbuseStore({ auditLogPath }) {
  ensureParentDir(auditLogPath);

  const quarantineByCode = new Map();
  for (const event of readJsonLines(auditLogPath)) {
    if (event.action === "quarantine_code" && event.shortCode) {
      quarantineByCode.set(event.shortCode, event);
    }
    if (event.action === "release_code" && event.shortCode) {
      quarantineByCode.delete(event.shortCode);
    }
  }

  function appendAudit(event) {
    const entry = {
      ...event,
      createdAt: event.createdAt || new Date().toISOString(),
    };

    fs.appendFileSync(auditLogPath, `${JSON.stringify(entry)}\n`);

    if (entry.action === "quarantine_code" && entry.shortCode) {
      quarantineByCode.set(entry.shortCode, entry);
    }
    if (entry.action === "release_code" && entry.shortCode) {
      quarantineByCode.delete(entry.shortCode);
    }

    return entry;
  }

  function getQuarantine(shortCode) {
    return quarantineByCode.get(shortCode) || null;
  }

  function listAuditEvents(limit = 50) {
    const events = readJsonLines(auditLogPath);
    return events.slice(Math.max(events.length - limit, 0)).reverse();
  }

  return {
    appendAudit,
    getQuarantine,
    listAuditEvents,
  };
}

module.exports = {
  createAbuseStore,
};
