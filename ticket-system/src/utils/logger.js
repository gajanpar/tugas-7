const fs = require('fs');
const path = require('path');

// Ensure logs directory exists
const logsDir = path.join(__dirname, '..', '..', 'logs');
if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const logFile = path.join(logsDir, 'app.log');

/**
 * Formats a log message with timestamp and level.
 * @param {'INFO'|'WARN'|'ERROR'|'DEBUG'} level - Log severity level
 * @param {string} message - The message to log
 * @returns {string} Formatted log string
 */
function formatMessage(level, message) {
  const timestamp = new Date().toISOString();
  return `[${timestamp}] [${level}] ${message}`;
}

/**
 * Writes a log entry to both console and log file.
 * @param {'INFO'|'WARN'|'ERROR'|'DEBUG'} level - Log severity level
 * @param {string} message - The message to log
 */
function writeLog(level, message) {
  const formatted = formatMessage(level, message);

  // Console output with color coding
  switch (level) {
    case 'ERROR':
      console.error(`\x1b[31m${formatted}\x1b[0m`);  // Red
      break;
    case 'WARN':
      console.warn(`\x1b[33m${formatted}\x1b[0m`);   // Yellow
      break;
    case 'DEBUG':
      console.log(`\x1b[36m${formatted}\x1b[0m`);    // Cyan
      break;
    default:
      console.log(`\x1b[32m${formatted}\x1b[0m`);    // Green
  }

  // Append to log file
  try {
    fs.appendFileSync(logFile, formatted + '\n');
  } catch (err) {
    console.error('Failed to write to log file:', err.message);
  }
}

/**
 * Logger utility providing console + file logging with severity levels.
 * Supports INFO, WARN, ERROR, and DEBUG levels.
 */
const logger = {
  /**
   * Log an informational message.
   * @param {string} message
   */
  info: (message) => writeLog('INFO', message),

  /**
   * Log a warning message.
   * @param {string} message
   */
  warn: (message) => writeLog('WARN', message),

  /**
   * Log an error message.
   * @param {string} message
   */
  error: (message) => writeLog('ERROR', message),

  /**
   * Log a debug message.
   * @param {string} message
   */
  debug: (message) => writeLog('DEBUG', message),
};

module.exports = logger;
