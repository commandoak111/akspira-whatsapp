import type { Store } from '../store/store.ts';
import { badRequest } from '../core/errors.ts';
import type { ContactsService } from './contacts.service.ts';

/** Minimal RFC4180 CSV parser: quotes, escaped quotes, CRLF. Pure + tested. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const src = (text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

export function csvEscape(value: string): string {
  // Spreadsheet formula injection: a cell starting with = + - @ (or tab/CR
  // then one) executes as a formula when the export is opened in Excel/
  // Sheets. Prefix with a single quote to neutralise (OWASP guidance).
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Normalise an Indian mobile to waId (91 + 10 digits).
 * Accepts: 9876543210, 09876543210, 919876543210, +91 98765 43210.
 * Rejects landlines/short/invalid (mobile must start 6-9). Returns null if invalid.
 */
export function normalizeIndianMobile(raw: string): string | null {
  let digits = (raw || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length !== 10 || !/^[6-9]\d{9}$/.test(digits)) return null;
  return `91${digits}`;
}

export interface CsvImportReport {
  created: number; skippedDuplicates: number;
  /** Alias for skippedDuplicates (older UI read `skipped` and showed undefined). */
  skipped: number;
  errors: Array<{ row: number; value: string; reason: string }>;
  contactIds: string[];
  /** Wave2 dry-run: true when nothing was written; created = would-create. */
  dryRun: boolean;
  wouldCreate: number;
  totalRows: number;
}

/**
 * CSV import. Header required; recognised columns (case-insensitive):
 * phone|wa_id|mobile|number (required), name, tags (; or | separated),
 * opt_in_source|source. Opt-in source is REQUIRED per row or via default
 * option — WhatsApp policy: only message people who opted in, and we must
 * be able to prove where consent came from.
 */
export class ContactsCsvService {
  store: Store;
  contacts: ContactsService;
  constructor(store: Store, contacts: ContactsService) { this.store = store; this.contacts = contacts; }

  importCsv(tenantId: string, projectId: string, csvText: string,
    opts: { optInSource?: string; dryRun?: boolean } = {}): CsvImportReport {
    if (opts.optInSource !== undefined && typeof opts.optInSource !== 'string') {
      throw badRequest('optInSource must be a string');
    }
    const project = this.contacts.getProject(tenantId, projectId);
    const rows = parseCsv(csvText);
    if (rows.length < 2) throw badRequest('CSV needs a header row and at least one data row');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (names: string[]) => header.findIndex((h) => names.includes(h));
    const phoneCol = col(['phone', 'wa_id', 'waid', 'mobile', 'number', 'whatsapp']);
    if (phoneCol < 0) throw badRequest('CSV header must include a phone/mobile/wa_id column');
    const nameCol = col(['name', 'customer', 'customer_name']);
    const tagsCol = col(['tags', 'tag']);
    const sourceCol = col(['opt_in_source', 'optin_source', 'source', 'consent_source']);

    // Pass 1: validate every row, mutate nothing. Dry-run returns this
    // exact plan; real import quota-checks the whole batch before the
    // first create, so a quota failure never leaves a partial import.
    const report: CsvImportReport = {
      created: 0, skippedDuplicates: 0, skipped: 0, errors: [], contactIds: [],
      dryRun: Boolean(opts.dryRun), wouldCreate: 0, totalRows: rows.length - 1,
    };
    const seenInFile = new Set<string>();
    const plan: Array<{ waId: string; name?: string; tags: string[]; source: string }> = [];
    for (let i = 1; i < rows.length; i += 1) {
      const cells = rows[i];
      const rawPhone = (cells[phoneCol] || '').trim();
      const waId = normalizeIndianMobile(rawPhone);
      if (!waId) {
        report.errors.push({ row: i + 1, value: rawPhone, reason: 'Invalid Indian mobile number' });
        continue;
      }
      const source = (sourceCol >= 0 ? (cells[sourceCol] || '').trim() : '') || opts.optInSource?.trim() || '';
      if (!source) {
        report.errors.push({ row: i + 1, value: rawPhone, reason: 'opt-in source required (column opt_in_source or import option)' });
        continue;
      }
      if (seenInFile.has(waId)) { report.skippedDuplicates += 1; continue; }
      seenInFile.add(waId);
      const existing = this.contacts.findByWaId(project.id, waId);
      if (existing && existing.tenantId === tenantId) { report.skippedDuplicates += 1; continue; }
      const tags = tagsCol >= 0
        ? (cells[tagsCol] || '').split(/[;|]/).map((t) => t.trim()).filter(Boolean)
        : [];
      plan.push({
        waId, tags, source,
        name: nameCol >= 0 ? (cells[nameCol] || '').trim() || undefined : undefined,
      });
    }
    report.skipped = report.skippedDuplicates;
    report.wouldCreate = plan.length;
    if (opts.dryRun) {
      report.created = 0;
      return report;
    }
    this.contacts.billing?.assertQuota(tenantId, 'contacts', plan.length);
    for (const row of plan) {
      const contact = this.contacts.createContact(tenantId, {
        projectId: project.id, waId: row.waId, name: row.name,
        tags: row.tags, optInSource: row.source,
      }, { skipQuota: true }); // whole batch already quota-checked above
      report.created += 1;
      report.contactIds.push(contact.id);
    }
    this.store.auditLog(tenantId, 'system', 'contacts.csv_imported',
      `${report.created} created, ${report.skippedDuplicates} duplicates, ${report.errors.length} errors`);
    return report;
  }

  exportCsv(tenantId: string, projectId?: string): string {
    const list = this.contacts.listContacts(tenantId, { projectId });
    const lines = ['phone,name,tags,opted_in,opt_in_source,created_at'];
    for (const c of list) {
      lines.push([c.waId, c.name || '', c.tags.join(';'), String(c.optedIn), c.optInSource || '', c.createdAt]
        .map(csvEscape).join(','));
    }
    return lines.join('\n') + '\n';
  }
}
