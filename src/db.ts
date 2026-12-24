import postgres from "postgres";

const text = (oid: number) => ({ to: oid, from: [oid], parse: (x: string) => x, serialize: (x: string) => x });

export const connect = (url: string) =>
  postgres(url, {
    onnotice: () => {},
    types: {
      // Amounts are checked to be safe integers before they are written.
      int8: { to: 20, from: [20], parse: Number, serialize: String },
      date: text(1082),
    },
  });
export type Sql = ReturnType<typeof connect>;

/** Creates the database when it is missing, then applies the schema. Safe to run again. */
export async function prepareDatabase(url: string, schema: string): Promise<void> {
  const admin = new URL(url);
  const name = admin.pathname.slice(1);
  admin.pathname = "/postgres";
  const server = connect(admin.href);
  try {
    const [found] = await server`select 1 from pg_database where datname = ${name}`;
    if (!found) await server`create database ${server(name)}`;
  } finally {
    await server.end();
  }
  const db = connect(url);
  try {
    await db.unsafe(schema);
  } finally {
    await db.end();
  }
}
