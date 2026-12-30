import type Database from 'better-sqlite3'
/** Append new steps at the end; never edit a shipped one. The index is stored in PRAGMA user_version. */
export const migrations: string[] = [
`
CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
CREATE TABLE secrets (key TEXT PRIMARY KEY, value BLOB NOT NULL);
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE staff (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','manager','staff')), color TEXT NOT NULL DEFAULT '#0f6b5c',
  active INTEGER NOT NULL DEFAULT 1, commission_pct REAL NOT NULL DEFAULT 0, external_id TEXT, pin_hash TEXT, created_at TEXT NOT NULL);
CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, name_fr TEXT NOT NULL DEFAULT '', color TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE items (id TEXT PRIMARY KEY, category_id TEXT REFERENCES categories(id), kind TEXT NOT NULL CHECK (kind IN ('service','product')), name TEXT NOT NULL, name_fr TEXT NOT NULL DEFAULT '',
  price_cents INTEGER, duration_min INTEGER, tax_ids TEXT NOT NULL DEFAULT '[]', sku TEXT, track_stock INTEGER NOT NULL DEFAULT 0, stock_qty INTEGER NOT NULL DEFAULT 0, low_stock_at INTEGER,
  sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, external_id TEXT);
CREATE TABLE stock_moves (id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES items(id), delta INTEGER NOT NULL, reason TEXT NOT NULL, sale_id TEXT, at TEXT NOT NULL);
CREATE TABLE customers (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', birthday TEXT, external_id TEXT UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE tickets (id TEXT PRIMARY KEY, json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE shifts (id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, opened_at TEXT NOT NULL, opened_by TEXT NOT NULL, closed_at TEXT, closed_by TEXT, float_cents INTEGER NOT NULL, expected_cents INTEGER, counted_cents INTEGER, note TEXT NOT NULL DEFAULT '');
CREATE UNIQUE INDEX one_open_shift ON shifts ((1)) WHERE closed_at IS NULL;
CREATE TABLE cash_moves (id TEXT PRIMARY KEY, shift_id TEXT NOT NULL REFERENCES shifts(id), type TEXT NOT NULL CHECK (type IN ('in','out')), amount_cents INTEGER NOT NULL CHECK (amount_cents > 0), reason TEXT NOT NULL, staff_name TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE sales (id TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE, type TEXT NOT NULL CHECK (type IN ('sale','refund')), refund_of TEXT REFERENCES sales(id), reason TEXT NOT NULL DEFAULT '',
  ticket_id TEXT UNIQUE, shift_id TEXT NOT NULL REFERENCES shifts(id), cashier_id TEXT NOT NULL, cashier_name TEXT NOT NULL, customer_id TEXT, customer_name TEXT, note TEXT NOT NULL DEFAULT '',
  subtotal_cents INTEGER NOT NULL, discount_cents INTEGER NOT NULL, net_cents INTEGER NOT NULL, tax_cents INTEGER NOT NULL, taxes TEXT NOT NULL, total_cents INTEGER NOT NULL, tip_cents INTEGER NOT NULL, rounding_cents INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX sales_at ON sales(created_at); CREATE INDEX sales_customer ON sales(customer_id); CREATE INDEX sales_refund ON sales(refund_of); CREATE INDEX sales_shift ON sales(shift_id);
CREATE TABLE sale_lines (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL REFERENCES sales(id), pos INTEGER NOT NULL, kind TEXT NOT NULL, item_id TEXT, category_name TEXT, name TEXT NOT NULL, qty INTEGER NOT NULL, unit_cents INTEGER NOT NULL,
  gross_cents INTEGER NOT NULL, discount_cents INTEGER NOT NULL, net_cents INTEGER NOT NULL, tax_cents INTEGER NOT NULL, taxes TEXT NOT NULL, staff_id TEXT, staff_name TEXT, commission_pct REAL NOT NULL DEFAULT 0, gift_code TEXT, refund_of TEXT REFERENCES sale_lines(id));
CREATE INDEX lines_sale ON sale_lines(sale_id); CREATE INDEX lines_refund ON sale_lines(refund_of);
CREATE TABLE payments (id TEXT PRIMARY KEY, ticket_id TEXT, sale_id TEXT REFERENCES sales(id), method TEXT NOT NULL, amount_cents INTEGER NOT NULL, tip_cents INTEGER NOT NULL DEFAULT 0, tendered_cents INTEGER, change_cents INTEGER NOT NULL DEFAULT 0, rounding_cents INTEGER NOT NULL DEFAULT 0,
  reference TEXT, card_last4 TEXT, card_brand TEXT, gift_code TEXT, attempt_id TEXT UNIQUE, voided_at TEXT, void_reason TEXT, created_at TEXT NOT NULL);
CREATE INDEX pay_ticket ON payments(ticket_id); CREATE INDEX pay_sale ON payments(sale_id);
CREATE TABLE tip_shares (sale_id TEXT NOT NULL REFERENCES sales(id), staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, cents INTEGER NOT NULL, PRIMARY KEY (sale_id, staff_id));
CREATE TABLE terminal_attempts (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, provider TEXT NOT NULL, reference TEXT NOT NULL UNIQUE, amount_cents INTEGER NOT NULL, tip_cents INTEGER NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', transaction_id TEXT, card_last4 TEXT, card_brand TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE UNIQUE INDEX one_live_attempt ON terminal_attempts ((1)) WHERE status IN ('sending','waiting','unknown');
CREATE TABLE gift_cards (code TEXT PRIMARY KEY, active INTEGER NOT NULL DEFAULT 1, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE gift_entries (id TEXT PRIMARY KEY, code TEXT NOT NULL REFERENCES gift_cards(code), delta_cents INTEGER NOT NULL, kind TEXT NOT NULL, sale_number INTEGER, payment_id TEXT, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX gift_code ON gift_entries(code);
CREATE TABLE appointments (id TEXT PRIMARY KEY, start_at TEXT NOT NULL, json TEXT NOT NULL, ticket_id TEXT, sale_id TEXT);
CREATE INDEX appt_at ON appointments(start_at);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, staff_name TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE TRIGGER sales_no_delete BEFORE DELETE ON sales BEGIN SELECT RAISE(ABORT, 'sales are permanent'); END;
CREATE TRIGGER sales_no_update BEFORE UPDATE ON sales BEGIN SELECT RAISE(ABORT, 'sales are permanent'); END;
CREATE TRIGGER lines_no_delete BEFORE DELETE ON sale_lines BEGIN SELECT RAISE(ABORT, 'sales are permanent'); END;
CREATE TRIGGER lines_no_update BEFORE UPDATE ON sale_lines BEGIN SELECT RAISE(ABORT, 'sales are permanent'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'the log is permanent'); END;
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'the log is permanent'); END;
`,
`ALTER TABLE items ADD COLUMN price_from INTEGER NOT NULL DEFAULT 0;`,
`ALTER TABLE items ADD COLUMN addon INTEGER NOT NULL DEFAULT 0;`,
`ALTER TABLE items ADD COLUMN addon_with TEXT NOT NULL DEFAULT '[]';`,
`ALTER TABLE items ADD COLUMN card TEXT;`,
// what the team system said last time, so only a change made there changes the register
`ALTER TABLE staff ADD COLUMN external_name TEXT; ALTER TABLE staff ADD COLUMN external_active INTEGER;`,
// both catalog names stay with the sale, so its receipt prints in the store's receipt language whatever the screen language was
`ALTER TABLE sale_lines ADD COLUMN name_en TEXT; ALTER TABLE sale_lines ADD COLUMN name_fr TEXT;
-- receipts are in one language now: a bilingual store in Quebec continues in French, any other in its screen language
UPDATE settings SET json = json_set(json, '$.receipt.lang', CASE WHEN EXISTS (SELECT 1 FROM json_each(settings.json, '$.taxes') t WHERE json_extract(t.value, '$.id') = 'qst') THEN 'fr' ELSE COALESCE(json_extract(json, '$.language'), 'en') END)
  WHERE json_extract(json, '$.receipt.lang') = 'both';`,
// a refund sent to the card company: saved before it is sent, and turned into a refund receipt once the money went back
`CREATE TABLE card_refunds (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL REFERENCES sales(id), payment_id TEXT NOT NULL REFERENCES payments(id), provider TEXT NOT NULL, original_id TEXT NOT NULL, amount_cents INTEGER NOT NULL,
  input TEXT NOT NULL, plan TEXT, staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, audit_name TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '', transaction_id TEXT UNIQUE, refund_sale_id TEXT REFERENCES sales(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX card_refund_sale ON card_refunds(sale_id);
CREATE UNIQUE INDEX one_live_refund ON card_refunds(sale_id) WHERE status IN ('sending','waiting','unknown');`,
// one service done by several people: what each did of the line's net amount. The sale itself never changes.
`CREATE TABLE line_shares (line_id TEXT NOT NULL REFERENCES sale_lines(id), staff_id TEXT NOT NULL, staff_name TEXT NOT NULL, commission_pct REAL NOT NULL, cents INTEGER NOT NULL CHECK (cents > 0), PRIMARY KEY (line_id, staff_id));`,
// days whose totals changed since they were last sent to the reports website. A shared tip or service changes a past day.
`CREATE TABLE site_days (day TEXT PRIMARY KEY, rev INTEGER NOT NULL DEFAULT 0);
CREATE TRIGGER site_sale AFTER INSERT ON sales BEGIN INSERT INTO site_days (day) VALUES (date(NEW.created_at, 'localtime')) ON CONFLICT(day) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER site_tip_in AFTER INSERT ON tip_shares BEGIN INSERT INTO site_days (day) SELECT date(created_at, 'localtime') FROM sales WHERE id = NEW.sale_id ON CONFLICT(day) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER site_tip_out AFTER DELETE ON tip_shares BEGIN INSERT INTO site_days (day) SELECT date(created_at, 'localtime') FROM sales WHERE id = OLD.sale_id ON CONFLICT(day) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER site_share_in AFTER INSERT ON line_shares BEGIN INSERT INTO site_days (day) SELECT date(s.created_at, 'localtime') FROM sales s JOIN sale_lines l ON l.sale_id = s.id WHERE l.id = NEW.line_id ON CONFLICT(day) DO UPDATE SET rev = rev + 1; END;
CREATE TRIGGER site_share_out AFTER DELETE ON line_shares BEGIN INSERT INTO site_days (day) SELECT date(s.created_at, 'localtime') FROM sales s JOIN sale_lines l ON l.sale_id = s.id WHERE l.id = OLD.line_id ON CONFLICT(day) DO UPDATE SET rev = rev + 1; END;`
]
export function migrate(db: Database.Database): void {
  const at = db.pragma('user_version', { simple: true }) as number
  if (at > migrations.length) throw new Error('This data was made by a newer version of the register. Please install the latest version.')
  for (let i = at; i < migrations.length; i++) db.transaction(() => { db.exec(migrations[i]); db.pragma(`user_version = ${i + 1}`) })()
}
