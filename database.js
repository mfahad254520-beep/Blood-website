const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'bloodlink.db');

let db = null;

// ── Persist to disk ─────────────────────────────────────
function saveToDisk() {
  try {
    const data = db.export();
    const buffer = Buffer.from(data);
    // Write to a temp file first, then rename for safety (atomic write)
    const tmpPath = DB_PATH + '.tmp';
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, DB_PATH);
  } catch (err) {
    console.error('Failed to save database to disk:', err);
    // Fallback: write directly
    try {
      const data = db.export();
      fs.writeFileSync(DB_PATH, Buffer.from(data));
    } catch (e) {
      console.error('Fallback save also failed:', e);
    }
  }
}

// ── Initialize ──────────────────────────────────────────
async function init() {
  const SQL = await initSqlJs();

  // Load existing DB file or create new
  if (fs.existsSync(DB_PATH)) {
    try {
      const fileBuffer = fs.readFileSync(DB_PATH);
      db = new SQL.Database(fileBuffer);
      console.log('  ✓ Loaded existing database from:', DB_PATH);
    } catch (err) {
      console.warn('  ⚠ Could not load existing DB, creating fresh one:', err.message);
      db = new SQL.Database();
    }
  } else {
    db = new SQL.Database();
    console.log('  ✓ Created new database');
  }

  // Create table & indexes
  db.run(`
    CREATE TABLE IF NOT EXISTS donors (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL,
      blood_group TEXT    NOT NULL,
      mobile      TEXT    NOT NULL,
      address     TEXT    NOT NULL,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_blood_group ON donors(blood_group)');
  db.run('CREATE INDEX IF NOT EXISTS idx_address     ON donors(address)');

  saveToDisk();
  console.log('  ✓ Database ready:', DB_PATH);
}

// ── Helpers: convert sql.js results to plain objects ────
function queryAll(sql, params) {
  try {
    const stmt = db.prepare(sql);
    if (params) stmt.bind(params);
    const results = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject());
    }
    stmt.free();
    return results;
  } catch (err) {
    console.error('Query error:', sql, err);
    throw err;
  }
}

function queryOne(sql, params) {
  try {
    const stmt = db.prepare(sql);
    if (params) stmt.bind(params);
    let result = null;
    if (stmt.step()) {
      result = stmt.getAsObject();
    }
    stmt.free();
    return result;
  } catch (err) {
    console.error('Query error:', sql, err);
    throw err;
  }
}

// ── Public API ──────────────────────────────────────────
module.exports = {
  init,

  getAllDonors() {
    return queryAll('SELECT * FROM donors ORDER BY created_at DESC');
  },

  searchDonors(query) {
    const q = `%${query}%`;
    return queryAll(
      'SELECT * FROM donors WHERE blood_group LIKE ? OR address LIKE ? OR name LIKE ? ORDER BY created_at DESC',
      [q, q, q]
    );
  },

  addDonor({ name, blood_group, mobile, address }) {
    db.run(
      'INSERT INTO donors (name, blood_group, mobile, address) VALUES (?, ?, ?, ?)',
      [name.trim(), blood_group.toUpperCase().trim(), mobile.trim(), address.trim()]
    );

    // Get the ID of the newly inserted row
    const row = queryOne('SELECT last_insert_rowid() AS id');
    const id = row ? row.id : 0;

    // Save to disk immediately so data is never lost
    saveToDisk();

    console.log(`  + Donor registered: ${name} (${blood_group}) — ID: ${id}`);
    return { id };
  },

  deleteDonor(id) {
    // Check if donor exists first
    const exists = queryOne('SELECT id FROM donors WHERE id = ?', [id]);
    if (!exists) return false;

    db.run('DELETE FROM donors WHERE id = ?', [id]);
    saveToDisk();

    console.log(`  - Donor deleted: ID ${id}`);
    return true;
  },

  updateDonor(id, { name, blood_group, mobile, address }) {
    const exists = queryOne('SELECT id FROM donors WHERE id = ?', [id]);
    if (!exists) return false;

    db.run(
      'UPDATE donors SET name = ?, blood_group = ?, mobile = ?, address = ? WHERE id = ?',
      [name.trim(), blood_group.toUpperCase().trim(), mobile.trim(), address.trim(), id]
    );
    saveToDisk();

    console.log(`  ✎ Donor updated: ID ${id} → ${name} (${blood_group})`);
    return true;
  },

  bulkInsert(donors) {
    let count = 0;
    db.run('BEGIN TRANSACTION');
    try {
      for (const d of donors) {
        if (d.blood_group) {
          db.run(
            'INSERT INTO donors (name, blood_group, mobile, address) VALUES (?, ?, ?, ?)',
            [d.name.trim(), d.blood_group.toUpperCase().trim(), d.mobile.trim(), d.address.trim()]
          );
          count++;
        }
      }
      db.run('COMMIT');
    } catch (err) {
      db.run('ROLLBACK');
      throw err;
    }
    saveToDisk();
    console.log(`  + Bulk imported ${count} donors`);
    return count;
  },

  getStats() {
    const groups = queryAll('SELECT blood_group, COUNT(*) AS count FROM donors GROUP BY blood_group ORDER BY count DESC');
    const row = queryOne('SELECT COUNT(*) AS total FROM donors');
    const total = row ? row.total : 0;
    return { total, groups };
  },

  close() {
    if (db) {
      saveToDisk();
      db.close();
      console.log('  ✓ Database closed safely');
    }
  },
};
