import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("126_ProjectionProjectsContainer", (it) => {
  it.effect("adds an empty container column, so existing projects stay host projects", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 125 });
      yield* sql`
        INSERT INTO projection_projects
          (project_id, title, workspace_root, scripts_json, created_at, updated_at)
        VALUES ('host', 'repo', '/tmp/host', '[]', '2026-10-01', '2026-10-01')
      `;
      yield* runMigrations();
      assert.deepStrictEqual(
        yield* sql`SELECT project_id, container_json FROM projection_projects`,
        [{ project_id: "host", container_json: null }],
      );
    }),
  );
});
