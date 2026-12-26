import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

process.env.DATABASE_URL ??=
  "postgres://user:pass@127.0.0.1:5432/upright_batch_item_name_test";

const { pool } = await import("../lib/db.js");
const { getBatchById, getBatches } = await import("../api-functions/batches.js");
const { resetBomPhaseColumnCacheForTests } = await import("../lib/bomPhase.js");
const { resetBatchProgressForTests } = await import("../lib/batchProgress.js");

pool.options.connectionTimeoutMillis = 500;

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function deletedItemBatch() {
  return {
    id: 12,
    item_id: null,
    item_name: "Lavender Soap",
    sku: "LOT-12",
    status: "complete",
    quantity: 4,
    phases: [],
    components: [
      {
        id: 3,
        item_id: null,
        name: "Olive Oil",
        quantity_allocated: 2,
        unit_of_measure: "fl_oz",
      },
    ],
  };
}

after(async () => {
  await pool.end();
});

describe("batch queries keep names after an item is deleted", { concurrency: 1 }, () => {
  it("lists batches with the saved item name when item_id is null", async () => {
    resetBomPhaseColumnCacheForTests();
    resetBatchProgressForTests();
    const queries = [];
    pool.query = async (sql, params = []) => {
      const text = String(sql);
      queries.push({ sql: text, params });
      if (text.includes("information_schema") || text.includes("WITH RECURSIVE")) {
        return { rows: [] };
      }
      if (text.includes("to_regclass")) return { rows: [{ regclass: null }] };
      if (text.includes("FROM batches")) {
        return { rows: [deletedItemBatch()] };
      }
      throw new Error(text);
    };

    const res = mockRes();
    await getBatches({ auth: { clientId: 4 } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body[0].item_id, null);
    assert.equal(res.body[0].item_name, "Lavender Soap");
    assert.equal(res.body[0].components[0].item_id, null);
    assert.equal(res.body[0].components[0].name, "Olive Oil");

    const listSql = queries.find((query) => query.sql.includes("FROM batches b"));
    assert.match(listSql.sql, /LEFT JOIN items i ON i\.id = b\.item_id/);
    assert.match(
      listSql.sql,
      /COALESCE\(i\.name, b\.item_name, 'Deleted item'\) AS item_name/
    );
    assert.match(
      listSql.sql,
      /LEFT JOIN items ci ON ci\.id = bc\.item_id AND ci\.client_id = b\.client_id/
    );
    assert.match(
      listSql.sql,
      /COALESCE\(ci\.name, bc\.item_name, 'Deleted item'\)/
    );
    assert.doesNotMatch(listSql.sql, /(?<!LEFT )JOIN items i ON i\.id = b\.item_id/);
    assert.doesNotMatch(listSql.sql, /(?<!LEFT )JOIN items ci ON ci\.id = bc\.item_id/);
  });

  it("returns batch detail with the saved item name when item_id is null", async () => {
    resetBomPhaseColumnCacheForTests();
    resetBatchProgressForTests();
    const queries = [];
    pool.query = async (sql, params = []) => {
      const text = String(sql);
      queries.push({ sql: text, params });
      if (text.includes("information_schema") || text.includes("WITH RECURSIVE")) {
        return { rows: [] };
      }
      if (text.includes("to_regclass")) return { rows: [{ regclass: null }] };
      if (text.includes("FROM batches")) {
        return { rows: [deletedItemBatch()] };
      }
      throw new Error(text);
    };
    pool.connect = async () => ({
      async query(sql) {
        const text = String(sql);
        queries.push({ sql: text, params: [] });
        if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
          return { rows: [] };
        }
        throw new Error(text);
      },
      release() {},
    });

    const res = mockRes();
    await getBatchById({ auth: { clientId: 4 }, params: { id: "12" } }, res);

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.item_id, null);
    assert.equal(res.body.item_name, "Lavender Soap");
    assert.equal(res.body.components[0].item_id, null);
    assert.equal(res.body.components[0].name, "Olive Oil");

    const detailSql = queries.find((query) => query.sql.includes("FROM batches b"));
    assert.match(detailSql.sql, /LEFT JOIN items i ON i\.id = b\.item_id/);
    assert.match(
      detailSql.sql,
      /COALESCE\(i\.name, b\.item_name, 'Deleted item'\) AS item_name/
    );
    assert.deepEqual(detailSql.params, ["12", 4]);
  });
});
