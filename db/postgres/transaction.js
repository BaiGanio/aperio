export async function withPgTransaction(store, work) {
  const client = await store.pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function inSavepoint(client, work) {
  await client.query('SAVEPOINT item');
  try {
    const result = await work();
    await client.query('RELEASE SAVEPOINT item');
    return result;
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT item');
    throw err;
  }
}
