require('dotenv').config();
const express = require('express');
const helmet  = require('helmet');
const multer  = require('multer');
const XLSX    = require('xlsx');
const path    = require('path');
const db      = require('./database');

const app  = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'bloodlink2024';

// ── Middleware ───────────────────────────────────────────
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// File upload (in-memory, max 10 MB)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

// ── Admin Auth Middleware ────────────────────────────────
function requireAdmin(req, res, next) {
  const pw = req.headers['x-admin-password'];
  if (pw !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Invalid admin password' });
  }
  next();
}

// ── Pakistani Phone Validation ──────────────────────────
function validatePakistaniPhone(phone) {
  // Strip spaces, dashes, parentheses
  let cleaned = phone.replace(/[\s\-\(\)]/g, '');

  // Handle +92 prefix → convert to 0
  if (cleaned.startsWith('+92')) {
    cleaned = '0' + cleaned.slice(3);
  } else if (cleaned.startsWith('92') && cleaned.length === 12) {
    cleaned = '0' + cleaned.slice(2);
  }

  // Must be 11 digits starting with 03
  if (!/^03[0-9]{9}$/.test(cleaned)) {
    return { valid: false, error: 'Invalid Pakistani number. Must be 11 digits starting with 03 (e.g., 03001234567)' };
  }

  return { valid: true, cleaned: cleaned };
}

// ── PUBLIC ROUTES ───────────────────────────────────────

// Search / list donors
app.get('/api/donors', (req, res) => {
  try {
    const q = req.query.q;
    const donors = q ? db.searchDonors(q) : db.getAllDonors();
    res.json({ donors, count: donors.length });
  } catch (err) {
    console.error('GET /api/donors', err);
    res.status(500).json({ error: 'Failed to fetch donors' });
  }
});

// Register a new donor
app.post('/api/donors', (req, res) => {
  try {
    const { name, blood_group, mobile, address } = req.body;

    console.log('  → Registration attempt:', { name, blood_group, mobile: mobile ? '***' : 'missing', address });

    if (!name || !blood_group || !mobile || !address) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const validGroups = ['A+','A-','B+','B-','AB+','AB-','O+','O-'];
    if (!validGroups.includes(blood_group.toUpperCase().trim())) {
      return res.status(400).json({ error: 'Invalid blood group' });
    }

    // Validate Pakistani phone number
    const phoneCheck = validatePakistaniPhone(mobile);
    if (!phoneCheck.valid) {
      return res.status(400).json({ error: phoneCheck.error });
    }

    const result = db.addDonor({
      name:        name.trim(),
      blood_group: blood_group.trim(),
      mobile:      phoneCheck.cleaned,
      address:     address.trim(),
    });

    res.status(201).json({ message: 'Donor registered successfully', id: result.id });
  } catch (err) {
    console.error('POST /api/donors ERROR:', err.message, err.stack);
    res.status(500).json({ error: 'Failed to register donor' });
  }
});

// Stats (public)
app.get('/api/stats', (req, res) => {
  try {
    res.json(db.getStats());
  } catch (err) {
    console.error('GET /api/stats', err);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

// ── ADMIN ROUTES ────────────────────────────────────────

// Verify admin password
app.post('/api/admin/verify', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    return res.json({ valid: true });
  }
  res.status(401).json({ valid: false, error: 'Invalid password' });
});

// Delete donor
app.delete('/api/donors/:id', requireAdmin, (req, res) => {
  try {
    const ok = db.deleteDonor(parseInt(req.params.id, 10));
    if (!ok) return res.status(404).json({ error: 'Donor not found' });
    res.json({ message: 'Donor deleted' });
  } catch (err) {
    console.error('DELETE /api/donors/:id', err);
    res.status(500).json({ error: 'Failed to delete donor' });
  }
});

// Update donor (admin only)
app.put('/api/donors/:id', requireAdmin, (req, res) => {
  try {
    const { name, blood_group, mobile, address } = req.body;

    if (!name || !blood_group || !mobile || !address) {
      return res.status(400).json({ error: 'All fields are required' });
    }

    const validGroups = ['A+','A-','B+','B-','AB+','AB-','O+','O-'];
    if (!validGroups.includes(blood_group.toUpperCase().trim())) {
      return res.status(400).json({ error: 'Invalid blood group' });
    }

    const phoneCheck = validatePakistaniPhone(mobile);
    if (!phoneCheck.valid) {
      return res.status(400).json({ error: phoneCheck.error });
    }

    const ok = db.updateDonor(parseInt(req.params.id, 10), {
      name:        name.trim(),
      blood_group: blood_group.trim(),
      mobile:      phoneCheck.cleaned,
      address:     address.trim(),
    });

    if (!ok) return res.status(404).json({ error: 'Donor not found' });
    res.json({ message: 'Donor updated successfully' });
  } catch (err) {
    console.error('PUT /api/donors/:id', err);
    res.status(500).json({ error: 'Failed to update donor' });
  }
});

// Import Excel
app.post('/api/donors/import', requireAdmin, upload.single('file'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const raw = XLSX.utils.sheet_to_json(ws);

    const donors = raw.map(r => ({
      name:        String(r.Name        || r.name        || 'Unknown Donor').trim(),
      blood_group: String(r['Blood Group'] || r.blood_group || r.blood || '').trim().toUpperCase(),
      mobile:      String(r.Mobile      || r.Phone       || r.mobile || r.phone || '').trim(),
      address:     String(r.Address     || r.City        || r.address || 'Unknown Location').trim(),
    })).filter(d => d.blood_group);

    const count = db.bulkInsert(donors);
    res.json({ message: `Successfully imported ${count} donors`, count });
  } catch (err) {
    console.error('POST /api/donors/import', err);
    res.status(500).json({ error: 'Failed to import file' });
  }
});

// Export Excel
app.get('/api/donors/export', requireAdmin, (req, res) => {
  try {
    const donors = db.getAllDonors();
    if (!donors.length) return res.status(404).json({ error: 'No donors to export' });

    const rows = donors.map(d => ({
      Name:         d.name,
      'Blood Group': d.blood_group,
      Mobile:       d.mobile,
      Address:      d.address,
      Registered:   d.created_at,
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Donors');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Disposition', 'attachment; filename=BloodLink_Backup.xlsx');
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buf);
  } catch (err) {
    console.error('GET /api/donors/export', err);
    res.status(500).json({ error: 'Failed to export data' });
  }
});

// ── SPA Fallback ────────────────────────────────────────
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Graceful Shutdown ───────────────────────────────────
process.on('SIGINT',  () => { db.close(); process.exit(); });
process.on('SIGTERM', () => { db.close(); process.exit(); });

// ── Boot (async for sql.js WASM init) ───────────────────
async function boot() {
  await db.init();
  app.listen(PORT, () => {
    console.log(`\n  🩸 BloodLink Server Running`);
    console.log(`  → http://localhost:${PORT}`);
    console.log(`  → Admin password: ${ADMIN_PASSWORD}\n`);
  });
}

boot().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
