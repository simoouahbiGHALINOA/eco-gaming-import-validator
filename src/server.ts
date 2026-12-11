import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { withPlatform } from "./platform.js";

const MAX_BODY_BYTES = 1_048_576;
const MAX_ROWS = 5_000;
const MAX_REPORTED_ERRORS = 100;
const schemas = {
  players: { required: ["player_id", "display_name", "region"], optional: ["joined_at"] },
  sessions: { required: ["session_id", "player_id", "map_id", "started_at", "status"], optional: ["ended_at"] },
  events: { required: ["event_id", "session_id", "player_id", "event_type", "occurred_at"], optional: ["score"] },
  maps: { required: ["map_id", "map_name", "mode", "max_players"], optional: [] }
} as const;
export type ImportKind = keyof typeof schemas;
export interface RowIssue { row: number; errors: string[]; }
export interface ValidationResult { kind: ImportKind; valid: boolean; totalRows: number; acceptedRows: number; totalErrors: number; errors: RowIssue[]; records: Array<Record<string, string | number>>; }
class ApiError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
function isObject(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quoteClosed = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') { quoted = false; quoteClosed = true; }
      else field += char;
      continue;
    }
    if (char === '"') {
      if (field.length !== 0 || quoteClosed) throw new ApiError("CSV contains a quote inside an unquoted field");
      quoted = true;
    } else if (char === ",") {
      row.push(field); field = ""; quoteClosed = false;
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
      row = []; field = ""; quoteClosed = false;
    } else {
      if (quoteClosed && char.trim() !== "") throw new ApiError("unexpected characters after a quoted CSV field");
      if (!quoteClosed) field += char;
    }
  }
  if (quoted) throw new ApiError("CSV contains an unterminated quoted field");
  row.push(field);
  if (row.some((cell) => cell.trim().length > 0)) rows.push(row);
  if (rows.length === 0) throw new ApiError("CSV must include a header row");
  return rows;
}
function validTimestamp(value: string): boolean { return Number.isFinite(Date.parse(value)) && value.trim().length > 0; }
function validateCsv(kind: ImportKind, csv: string): ValidationResult {
  const rows = parseCsv(csv);
  if (rows.length - 1 > MAX_ROWS) throw new ApiError(`CSV may contain at most ${MAX_ROWS} data rows`, 413);
  const header = rows[0].map((cell) => cell.trim().toLowerCase());
  const schema = schemas[kind];
  const expected = new Set<string>([...schema.required, ...schema.optional]);
  const headerProblems: string[] = [];
  for (const required of schema.required) if (!header.includes(required)) headerProblems.push(`missing required column: ${required}`);
  for (const item of header) if (!expected.has(item)) headerProblems.push(`unknown column: ${item || "<empty>"}`);
  if (new Set(header).size !== header.length) headerProblems.push("duplicate column names are not allowed");
  if (headerProblems.length > 0) throw new ApiError(headerProblems.join("; "));
  const records: Array<Record<string, string | number>> = [];
  const errors: RowIssue[] = [];
  let totalErrors = 0;
  for (let index = 1; index < rows.length; index += 1) {
    const cells = rows[index];
    const issues: string[] = [];
    if (cells.length !== header.length) issues.push(`expected ${header.length} columns, received ${cells.length}`);
    const row: Record<string, string> = {};
    for (let column = 0; column < header.length; column += 1) row[header[column]] = (cells[column] ?? "").trim();
    for (const required of schema.required) if (!row[required]) issues.push(`${required} is required`);
    const identityFields: Record<ImportKind, string> = { players: "player_id", sessions: "session_id", events: "event_id", maps: "map_id" };
    const id = row[identityFields[kind]];
    if (id && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(id)) issues.push(`${identityFields[kind]} must be at most 80 safe identifier characters`);
    if ((kind === "players") && row.display_name && row.display_name.length > 100) issues.push("display_name must be at most 100 characters");
    if (kind === "sessions") {
      if (row.started_at && !validTimestamp(row.started_at)) issues.push("started_at must be a valid timestamp");
      if (row.ended_at && !validTimestamp(row.ended_at)) issues.push("ended_at must be a valid timestamp");
      if (row.ended_at && row.started_at && Date.parse(row.ended_at) < Date.parse(row.started_at)) issues.push("ended_at must not precede started_at");
      if (row.status && !["active", "completed", "abandoned"].includes(row.status)) issues.push("status must be active, completed, or abandoned");
    }
    if (kind === "players" && row.joined_at && !validTimestamp(row.joined_at)) issues.push("joined_at must be a valid timestamp");
    if (kind === "events" && row.occurred_at && !validTimestamp(row.occurred_at)) issues.push("occurred_at must be a valid timestamp");
    if (kind === "events" && row.score) {
      const score = Number(row.score);
      if (!Number.isFinite(score) || score < 0) issues.push("score must be a non-negative number");
    }
    if (kind === "maps" && row.max_players) {
      const maxPlayers = Number(row.max_players);
      if (!Number.isInteger(maxPlayers) || maxPlayers < 1 || maxPlayers > 256) issues.push("max_players must be an integer from 1 to 256");
    }
    if (issues.length > 0) {
      totalErrors += issues.length;
      if (errors.length < MAX_REPORTED_ERRORS) errors.push({ row: index + 1, errors: issues });
    } else {
      const normalized: Record<string, string | number> = {};
      for (const key of header) normalized[key] = kind === "maps" && key === "max_players" ? Number(row[key]) : kind === "events" && key === "score" && row[key] ? Number(row[key]) : row[key];
      records.push(normalized);
    }
  }
  return { kind, valid: totalErrors === 0, totalRows: rows.length - 1, acceptedRows: records.length, totalErrors, errors, records };
}
async function readCsv(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    size += buffer.byteLength;
    if (size > MAX_BODY_BYTES) throw new ApiError("request body exceeds 1 MiB", 413);
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if ((request.headers["content-type"] ?? "").toLowerCase().includes("application/json")) {
    let input: unknown;
    try { input = JSON.parse(text) as unknown; } catch { throw new ApiError("request body must contain valid JSON or CSV"); }
    if (!isObject(input) || typeof input.csv !== "string") throw new ApiError("JSON body must contain a csv string");
    return input.csv;
  }
  return text;
}
function send(response: ServerResponse, status: number, body: unknown): void { response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); response.end(JSON.stringify(body)); }
export function createImportValidatorServer(): Server {
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "GET" && url.pathname === "/health") return send(response, 200, { status: "ok", service: "eco-gaming-import-validator" });
      if (request.method === "GET" && url.pathname === "/schemas") return send(response, 200, { schemas, maxRows: MAX_ROWS, maxBodyBytes: MAX_BODY_BYTES });
      const match = /^\/validate\/(players|sessions|events|maps)$/.exec(url.pathname);
      if (request.method === "POST" && match) {
        const result = validateCsv(match[1] as ImportKind, await readCsv(request));
        return send(response, result.valid ? 200 : 422, result);
      }
      return send(response, 404, { error: "not found" });
    } catch (error) {
      const status = error instanceof ApiError ? error.status : 500;
      return send(response, status, { error: error instanceof Error ? error.message : "internal server error" });
    }
  });
  return withPlatform(server, "eco-gaming-import-validator");
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const port = Number(process.env.PORT ?? 4173);
  const host = process.env.HOST ?? "127.0.0.1";
  createImportValidatorServer().listen(port, host, () => console.log(`eco-gaming-import-validator listening on http://${host}:${port}`));
}
