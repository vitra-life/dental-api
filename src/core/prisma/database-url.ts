import type { PoolConfig } from 'mariadb';

/**
 * Turns DATABASE_URL into options for the MariaDB driver.
 */
export function mariadbConfig(databaseUrl: string): PoolConfig {
  const url = new URL(databaseUrl);

  const sslaccept = url.searchParams.get('sslaccept');

  const allowPublicKeyRetrieval =
    url.searchParams.get('allowPublicKeyRetrieval') === 'true';

  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),

    connectTimeout: 10_000,

    allowPublicKeyRetrieval,

    ...(sslaccept === null
      ? {}
      : {
          ssl: {
            rejectUnauthorized:
              sslaccept !== 'accept_invalid_certs',
          },
        }),
  };
}