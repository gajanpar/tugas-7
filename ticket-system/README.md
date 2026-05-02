# 🎫 Ticket Booking System — Race Condition Prevention

High-concurrency e-commerce ticket booking system demonstrating **Race Condition** problems and their solutions using **Mutex (Redis Distributed Lock)** and **Semaphore (RabbitMQ prefetch_count)**.

---

## 📁 Project Structure

```
ticket-system/
├── src/
│   ├── app.js              # Main Express server
│   ├── redis.js             # Redis connection + Distributed Lock (SET NX)
│   ├── rabbitmq.js          # RabbitMQ connection + queue producer
│   ├── worker.js            # RabbitMQ consumer (Semaphore via prefetch=1)
│   ├── routes/
│   │   └── ticket.js        # POST /buy endpoints
│   └── utils/
│       └── logger.js        # Console + file logger
├── test/
│   └── load-test.js         # Concurrent load test (Promise.all)
├── results/
│   └── performance_report.json  # Generated after load test
├── .env                     # Environment configuration
├── package.json
└── README.md
```

---

## 🛠 Prerequisites

- **Node.js** v18+
- **Redis** server running on `localhost:6379`
- **RabbitMQ** server running on `localhost:5672`
- **Docker** (optional, for running Redis & RabbitMQ)

### Quick Start with Docker (Redis + RabbitMQ)

```bash
# Start Redis
docker run -d --name redis-ticket -p 6379:6379 redis:alpine

# Start RabbitMQ
docker run -d --name rabbitmq-ticket -p 5672:5672 -p 15672:15672 rabbitmq:3-management
```

---

## 🚀 Installation & Setup

```bash
# 1. Navigate to project directory
cd ticket-system

# 2. Install dependencies
npm install

# 3. Configure environment (edit .env if needed)
#    Default settings:
#    REDIS_URL=redis://127.0.0.1:6379
#    RABBITMQ_URL=amqp://guest:guest@127.0.0.1:5672
#    PORT=3000
#    INITIAL_TICKETS=100
```

---

## ▶️ Running the Application

### 1. Start the Express Server

```bash
npm start
# or
node src/app.js
```

Server starts on `http://localhost:3000` with endpoints:
- `POST /buy/unsafe` — No lock (Race Condition demo)
- `POST /buy/safe` — Redis Mutex (Distributed Lock)
- `POST /buy/queue` — RabbitMQ Semaphore (enqueue)
- `GET /status` — Check current ticket stock
- `POST /reset` — Reset ticket stock

### 2. Start the RabbitMQ Worker (separate terminal)

```bash
npm run worker
# or
node src/worker.js
```

### 3. Run Load Tests

```bash
# Test all methods (unsafe → safe → queue)
npm run test:all

# Test individual methods
npm run test:unsafe
npm run test:safe
npm run test:queue
```

---

## 📊 Phases Explained

### Phase 1 — Race Condition (No Lock)

`POST /buy/unsafe` demonstrates what happens without synchronization:

```
Request A: GET sisa_tiket → 1
Request B: GET sisa_tiket → 1    ← Both see 1 ticket!
Request A: DECRBY → 0
Request B: DECRBY → -1           ← OVERSOLD! Race condition!
```

**Expected result:** `sisa_tiket` goes **negative** (overselling).

### Phase 2 — Mutex Solution (Redis SET NX)

`POST /buy/safe` uses Redis Distributed Lock:

1. `SET lock:ticket <uuid> NX PX 5000` — Acquire lock (atomic)
2. Check stock → Decrement — **Critical Section** (protected)
3. Lua script `DEL` — Release lock (atomic check-and-delete)

**Retry strategy:** Exponential backoff (100ms × 2^attempt, max 3 retries).

### Phase 2 — Semaphore Solution (RabbitMQ prefetch)

`POST /buy/queue` + `worker.js`:

1. Producer enqueues purchase request to `ticket_queue`
2. Worker sets `channel.prefetch(1)` — **Binary Semaphore**
3. Worker processes ONE message at a time (serial execution)
4. `channel.ack(msg)` releases the semaphore permit

### Phase 3 — Data Consistency Verification

After running load tests with `/buy/safe` and `/buy/queue`:
- ✅ `sisa_tiket` NEVER goes below 0
- ✅ Each ticket owned by ONE unique buyer
- ✅ All critical sections marked with inline comments

### Phase 4 — Performance Analysis

Results saved to `results/performance_report.json`:

```json
{
  "method": "safe",
  "totalRequests": 100,
  "duration_ms": 1234,
  "successCount": 100,
  "failCount": 0,
  "finalStock": 0
}
```

---

## 🔑 Key Concepts

| Concept | Implementation | Location |
|---------|---------------|----------|
| **Mutex** | Redis `SET NX PX` | `src/redis.js` → `acquireLock()` |
| **Mutex Release** | Lua atomic script | `src/redis.js` → `releaseLock()` |
| **Semaphore** | RabbitMQ `prefetch(1)` | `src/worker.js` |
| **Critical Section** | Stock check + decrement | Marked with `// ===== CRITICAL SECTION =====` |
| **Race Condition** | Unprotected GET→DECRBY | `src/redis.js` → `buyTicketUnsafe()` |

---

## 📝 API Reference

### `POST /buy/unsafe`
Buy ticket without lock. Body: `{ "buyerId": "user1" }`

### `POST /buy/safe`
Buy ticket with Redis Mutex. Body: `{ "buyerId": "user1" }`

### `POST /buy/queue`
Enqueue purchase to RabbitMQ. Body: `{ "buyerId": "user1" }`

### `GET /status`
Returns: `{ "sisa_tiket": 95, "status": "ok" }`

### `POST /reset`
Reset stock. Body: `{ "count": 100 }`

---

## 📄 License

ISC
