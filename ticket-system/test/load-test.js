const http = require('http');
const fs = require('fs');
const path = require('path');

// ============================================================
// CONFIGURATION
// ============================================================
const BASE_URL = 'http://localhost:3000';
const TOTAL_REQUESTS = 200; // More requests than tickets to demonstrate race condition
const INITIAL_TICKETS = 100;

// ============================================================
// HELPERS
// ============================================================

/**
 * Makes a POST request to the given path.
 * @param {string} urlPath - The endpoint path (e.g. '/buy/unsafe')
 * @param {object} body - JSON body to send
 * @returns {Promise<{statusCode: number, data: object}>}
 */
function postRequest(urlPath, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const url = new URL(urlPath, BASE_URL);

    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
      },
    };

    const req = http.request(options, (res) => {
      let responseData = '';
      res.on('data', (chunk) => { responseData += chunk; });
      res.on('end', () => {
        try {
          resolve({ statusCode: res.statusCode, data: JSON.parse(responseData) });
        } catch {
          resolve({ statusCode: res.statusCode, data: { raw: responseData } });
        }
      });
    });

    req.on('error', (err) => reject(err));
    req.write(data);
    req.end();
  });
}

/**
 * Resets ticket stock via POST /reset.
 * @returns {Promise<void>}
 */
async function resetStock() {
  await postRequest('/reset', { count: INITIAL_TICKETS });
  console.log(`\n  Stock reset to ${INITIAL_TICKETS}`);
}

/**
 * Gets current ticket stock via GET /status.
 * @returns {Promise<number>}
 */
function getStatus() {
  return new Promise((resolve, reject) => {
    const url = new URL('/status', BASE_URL);
    http.get(url.toString(), (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data).sisa_tiket);
        } catch {
          resolve(-1);
        }
      });
    }).on('error', reject);
  });
}

/**
 * Runs a load test against the specified endpoint.
 * Fires TOTAL_REQUESTS concurrent requests using Promise.all.
 * 
 * @param {string} method - Test label ('unsafe', 'safe', 'queue')
 * @param {string} endpoint - API endpoint path
 * @returns {Promise<object>} Performance report for this test
 */
async function runLoadTest(method, endpoint) {
  console.log(`\n${'='.repeat(60)}`);
  console.log(`  LOAD TEST: ${method.toUpperCase()}`);
  console.log(`  Endpoint: POST ${endpoint}`);
  console.log(`  Concurrent Requests: ${TOTAL_REQUESTS}`);
  console.log(`${'='.repeat(60)}`);

  // Reset stock before test
  await resetStock();

  // Small delay to ensure stock is reset
  await new Promise((r) => setTimeout(r, 500));

  const stockBefore = await getStatus();
  console.log(`  Stock before: ${stockBefore}`);

  // ===== FIRE ALL REQUESTS CONCURRENTLY =====
  const startTime = Date.now();

  const promises = [];
  for (let i = 0; i < TOTAL_REQUESTS; i++) {
    const buyerId = `buyer_${method}_${String(i + 1).padStart(4, '0')}`;
    promises.push(
      postRequest(endpoint, { buyerId }).catch((err) => ({
        statusCode: 0,
        data: { success: false, message: err.message },
      }))
    );
  }

  const results = await Promise.all(promises);
  const endTime = Date.now();
  const duration = endTime - startTime;

  // ===== ANALYZE RESULTS =====
  let successCount = 0;
  let failCount = 0;
  const buyers = [];

  for (const r of results) {
    if (r.data && r.data.success) {
      successCount++;
      if (r.data.buyerId) buyers.push(r.data.buyerId);
    } else {
      failCount++;
    }
  }

  // For queue endpoint, wait for worker to finish processing
  if (method === 'queue') {
    console.log(`  Waiting for worker to finish processing...`);
    await new Promise((r) => setTimeout(r, 5000));
  }

  const finalStock = await getStatus();

  // Check for duplicates
  const uniqueBuyers = new Set(buyers);
  const hasDuplicates = uniqueBuyers.size !== buyers.length;

  const report = {
    method,
    totalRequests: TOTAL_REQUESTS,
    duration_ms: duration,
    successCount,
    failCount,
    finalStock,
    initialStock: INITIAL_TICKETS,
    ticketsSold: INITIAL_TICKETS - finalStock,
    oversold: finalStock < 0,
    duplicateBuyers: hasDuplicates,
    uniqueBuyerCount: uniqueBuyers.size,
  };

  // Print results
  console.log(`\n  --- RESULTS ---`);
  console.log(`  Duration:        ${duration}ms`);
  console.log(`  Success:         ${successCount}`);
  console.log(`  Failed:          ${failCount}`);
  console.log(`  Final Stock:     ${finalStock}`);
  console.log(`  Tickets Sold:    ${report.ticketsSold}`);
  console.log(`  Oversold:        ${report.oversold ? '⚠ YES (RACE CONDITION!)' : '✓ No'}`);
  console.log(`  Duplicate Buyer: ${hasDuplicates ? '⚠ YES' : '✓ No'}`);

  if (finalStock < 0) {
    console.log(`\n  ⚠ WARNING: Stock went NEGATIVE (${finalStock}). Race condition detected!`);
  }
  if (method !== 'queue' && finalStock === 0 && successCount === INITIAL_TICKETS) {
    console.log(`\n  ✓ PERFECT: Exactly ${INITIAL_TICKETS} tickets sold, no overselling.`);
  }

  return report;
}

/**
 * Main test runner. Accepts CLI argument: unsafe, safe, queue, or all.
 */
async function main() {
  const arg = process.argv[2] || 'all';
  const allReports = [];

  console.log('\n╔══════════════════════════════════════════════════════════╗');
  console.log('║     TICKET BOOKING SYSTEM — CONCURRENCY LOAD TEST      ║');
  console.log('╚══════════════════════════════════════════════════════════╝');
  console.log(`  Total requests per test: ${TOTAL_REQUESTS}`);
  console.log(`  Initial tickets: ${INITIAL_TICKETS}`);

  try {
    if (arg === 'unsafe' || arg === 'all') {
      allReports.push(await runLoadTest('unsafe', '/buy/unsafe'));
    }
    if (arg === 'safe' || arg === 'all') {
      allReports.push(await runLoadTest('safe', '/buy/safe'));
    }
    if (arg === 'queue' || arg === 'all') {
      allReports.push(await runLoadTest('queue', '/buy/queue'));
    }

    // Save performance report
    const resultsDir = path.join(__dirname, '..', 'results');
    if (!fs.existsSync(resultsDir)) {
      fs.mkdirSync(resultsDir, { recursive: true });
    }

    const reportPath = path.join(resultsDir, 'performance_report.json');
    const reportData = {
      timestamp: new Date().toISOString(),
      config: { totalRequests: TOTAL_REQUESTS, initialTickets: INITIAL_TICKETS },
      results: allReports,
    };

    fs.writeFileSync(reportPath, JSON.stringify(reportData, null, 2));
    console.log(`\n  ✓ Report saved to: ${reportPath}`);

    // Summary comparison table
    if (allReports.length > 1) {
      console.log('\n╔══════════════════════════════════════════════════════════╗');
      console.log('║                 PERFORMANCE COMPARISON                   ║');
      console.log('╠════════════╦══════════╦═════════╦═════════╦══════════════╣');
      console.log('║ Method     ║ Time(ms) ║ Success ║ Stock   ║ Oversold?    ║');
      console.log('╠════════════╬══════════╬═════════╬═════════╬══════════════╣');
      for (const r of allReports) {
        const m = r.method.padEnd(10);
        const t = String(r.duration_ms).padStart(8);
        const s = String(r.successCount).padStart(7);
        const st = String(r.finalStock).padStart(7);
        const o = (r.oversold ? '⚠ YES' : '✓ No').padEnd(12);
        console.log(`║ ${m} ║ ${t} ║ ${s} ║ ${st} ║ ${o} ║`);
      }
      console.log('╚════════════╩══════════╩═════════╩═════════╩══════════════╝');
    }
  } catch (err) {
    console.error(`\n  ✗ Test error: ${err.message}`);
    process.exit(1);
  }

  process.exit(0);
}

main();
