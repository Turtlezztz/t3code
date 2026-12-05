import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A Docker project's container settings; NULL is a host project.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(projection_projects)
  `;
  if (columns.some((column) => column.name === "container_json")) return;
  yield* sql`
    ALTER TABLE projection_projects
    ADD COLUMN container_json TEXT
  `;
});
