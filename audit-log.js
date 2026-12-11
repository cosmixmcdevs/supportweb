function logAudit(event, details = {}) {
  const record = {
    timestamp: new Date().toISOString(),
    event,
    ...details,
  };
  console.log(`[AUDIT] ${JSON.stringify(record)}`);
}

module.exports = { logAudit };
