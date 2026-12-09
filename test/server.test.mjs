import test from "node:test";
import assert from "node:assert/strict";
import { createImportValidatorServer } from "../dist/server.js";

async function withServer(run) {
  const server = createImportValidatorServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally { await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
}
async function validate(base, kind, csv) {
  return fetch(`${base}/validate/${kind}`, { method: "POST", headers: { "content-type": "text/csv" }, body: csv });
}

test("validates all four game import domains and quoted CSV values", async () => {
  await withServer(async (base) => {
    const cases = [
      ["players", 'player_id,display_name,region\np1,"Rook, The Brave",eu\n'],
      ["sessions", "session_id,player_id,map_id,started_at,status\ns1,p1,m1,2026-01-01T10:00:00Z,active\n"],
      ["events", "event_id,session_id,player_id,event_type,occurred_at,score\ne1,s1,p1,elimination,2026-01-01T10:01:00Z,12\n"],
      ["maps", "map_id,map_name,mode,max_players\nm1,Foundry,ranked,10\n"]
    ];
    for (const [kind, csv] of cases) {
      const response = await validate(base, kind, csv);
      assert.equal(response.status, 200, kind);
      const result = await response.json();
      assert.equal(result.acceptedRows, 1, kind);
      assert.equal(result.valid, true, kind);
    }
  });
});

test("reports row-level issues and rejects invalid CSV shape", async () => {
  await withServer(async (base) => {
    const invalid = await validate(base, "sessions", "session_id,player_id,map_id,started_at,status\ns1,p1,m1,not-a-date,paused\ns2,p2,m2,2026-01-02T00:00:00Z,active,extra\n");
    assert.equal(invalid.status, 422);
    const result = await invalid.json();
    assert.equal(result.acceptedRows, 0);
    assert.equal(result.totalErrors, 3);
    assert.deepEqual(result.errors.map((issue) => issue.row), [2, 3]);
    const malformed = await validate(base, "players", 'player_id,display_name,region\np1,"not closed,eu\n');
    assert.equal(malformed.status, 400);
    const missingHeader = await validate(base, "maps", "map_id,map_name\nm1,Map\n");
    assert.equal(missingHeader.status, 400);
  });
});

test("enforces bounded import rows and exposes explicit schemas", async () => {
  await withServer(async (base) => {
    const schemas = await fetch(`${base}/schemas`);
    assert.equal(schemas.status, 200);
    assert.deepEqual(Object.keys((await schemas.json()).schemas).sort(), ["events", "maps", "players", "sessions"]);
    const tooManyRows = await validate(base, "players", `player_id,display_name,region\n${"p1,Name,eu\n".repeat(5001)}`);
    assert.equal(tooManyRows.status, 413);
  });
});
