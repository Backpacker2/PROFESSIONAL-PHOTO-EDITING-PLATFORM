import { openCatalog, type CatalogDb } from "@/modules/catalog/db";

/** The app's single catalog connection, opened lazily in the browser. */
let connection: Promise<CatalogDb> | null = null;

export function getDb(): Promise<CatalogDb> {
  if (!connection) {
    connection = openCatalog().catch((error) => {
      connection = null;
      throw error;
    });
  }
  return connection;
}
