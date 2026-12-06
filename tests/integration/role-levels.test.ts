import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { Database } from '../../src/core/database';
import { migrate, SCHEMA_VERSION, validRootUniquenessExpression } from '../../src/core/migrations';
import { assignableRoles, canManageUsers, canUseAdminConsole, hasDeviceManagement, requireAdminConsole } from '../../src/core/roles';

async function withLegacyDatabase(check: (db: Database) => Promise<void>, schemaVersion: 5 | 6 = 5): Promise<void> {
  if (!['127.0.0.1', 'localhost'].includes(process.env.MYSQL_HOST || '') || process.env.MYSQL_DATABASE !== 'ar_rental_test') throw new Error('Use the dedicated localhost AR rental test environment.');
  const database = 'ar_role_levels_test_' + randomBytes(10).toString('hex');
  const settings = { host: process.env.MYSQL_HOST, port: Number(process.env.MYSQL_PORT || 3306), user: process.env.MYSQL_USER, password: process.env.MYSQL_PASSWORD };
  const control = await mysql.createConnection(settings);
  let db: Database | undefined, created = false;
  try {
    await control.query(`CREATE DATABASE ${database} CHARACTER SET utf8mb4`); created = true;
    db = new Database(mysql.createPool({ ...settings, database, connectionLimit: 6 }));
    let legacy = (await readFile('database/user-schema.sql', 'utf8'))
      .replace(/role enum\([^)]+\)/, schemaVersion === 5 ? "role enum('user','manager','root')" : "role enum('user','manager','admin','root')")
      .replace(/^\s*--.*$/gm, '');
    if (schemaVersion === 5) legacy = legacy.replace(/^.*root_singleton.*\n/gm, '');
    for (const sql of legacy.split(';').map(value => value.trim()).filter(Boolean)) await db.execute(sql);
    await db.execute('CREATE TABLE ar_schema_meta (name varchar(64) NOT NULL PRIMARY KEY, version int NOT NULL) ENGINE=InnoDB');
    await db.execute('INSERT INTO ar_schema_meta (name,version) VALUES (?,?)', ['ar-device-rental-api', schemaVersion]);
    await check(db);
  } finally {
    await db?.close();
    if (created) await control.query(`DROP DATABASE ${database}`);
    await control.end();
  }
}

describe.skipIf(process.env.RUN_INTEGRATION !== '1')('real MySQL four-level roles and global root uniqueness', () => {
  it('upgrades the old enum, preserves its root and enforces a single root even across AppIDs and direct concurrent SQL', async () => {
    await withLegacyDatabase(async db => {
      for (const [id, appid, role] of [[1, 'wx03dbf50c15cac06f', 'root'], [2, 'wx03dbf50c15cac06f', 'manager'], [3, 'wx1111111111111111', 'user']] as const) {
        await db.insert('ar_user', { id, appid, openid: 'synthetic-role-level-' + id, role });
      }
      await migrate(db); await migrate(db);
      const generated = await db.one("SELECT GENERATION_EXPRESSION AS expression FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='ar_user' AND COLUMN_NAME='root_singleton'");
      expect(validRootUniquenessExpression(generated!.expression)).toBe(true);
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(SCHEMA_VERSION);
      expect((await db.one("SHOW COLUMNS FROM ar_user WHERE Field='role'"))!.Type).toBe("enum('user','manager','adminer','root','developer')");
      expect(await db.query('SELECT id,role FROM ar_user ORDER BY id')).toEqual([{ id: 1, role: 'root' }, { id: 2, role: 'manager' }, { id: 3, role: 'user' }]);
      await db.execute("UPDATE ar_user SET role='adminer' WHERE id=2");
      await expect(db.execute("UPDATE ar_user SET role='root' WHERE id=3")).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
      await expect(db.insert('ar_user', { appid: 'wx2222222222222222', openid: 'synthetic-forbidden-root', role: 'root' })).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
      // Reset only synthetic test roles to let two AppIDs compete directly,
      // independently of the application's guard-row bootstrap protocol.
      await db.execute("UPDATE ar_user SET role='user' WHERE id=1");
      const competing = await Promise.allSettled([db.execute("UPDATE ar_user SET role='root' WHERE id=2"), db.execute("UPDATE ar_user SET role='root' WHERE id=3")]);
      expect(competing.filter(value => value.status === 'fulfilled')).toHaveLength(1);
      expect((competing.find(value => value.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'ER_DUP_ENTRY' });
      expect(Number((await db.one("SELECT COUNT(*) AS total FROM ar_user WHERE role='root'"))!.total)).toBe(1);
    });
  });

  it('refuses duplicate legacy roots without changing roles, enum or schema version', async () => {
    await withLegacyDatabase(async db => {
      await db.insert('ar_user', { id: 1, appid: 'wx03dbf50c15cac06f', openid: 'synthetic-root-one', role: 'root' });
      await db.insert('ar_user', { id: 2, appid: 'wx1111111111111111', openid: 'synthetic-root-two', role: 'root' });
      await expect(migrate(db)).rejects.toThrow('Multiple root accounts');
      expect(await db.query('SELECT id,role FROM ar_user ORDER BY id')).toEqual([{ id: 1, role: 'root' }, { id: 2, role: 'root' }]);
      expect((await db.one("SHOW COLUMNS FROM ar_user WHERE Field='role'"))!.Type).toBe("enum('user','manager','root')");
      expect(await db.one("SHOW COLUMNS FROM ar_user WHERE Field='root_singleton'")).toBeNull();
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(5);
    });
  });

  it('retries an interrupted migration with the enum and generated column already installed', async () => {
    await withLegacyDatabase(async db => {
      await db.insert('ar_user', { id: 1, appid: 'wx03dbf50c15cac06f', openid: 'synthetic-existing-root', role: 'root' });
      await db.execute("ALTER TABLE ar_user MODIFY COLUMN role enum('user','manager','admin','root') NOT NULL DEFAULT 'user'");
      await db.execute("ALTER TABLE ar_user ADD COLUMN root_singleton tinyint GENERATED ALWAYS AS (CASE WHEN role='root' THEN 1 ELSE NULL END) STORED");
      await migrate(db); await migrate(db);
      expect((await db.one('SELECT role FROM ar_user WHERE id=1'))!.role).toBe('root');
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(SCHEMA_VERSION);
      await expect(db.insert('ar_user', { appid: 'wx1111111111111111', openid: 'synthetic-retry-forbidden-root', role: 'root' })).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    });
  });

  it('renames existing schema-6 admins and audit roles without changing accounts or authority, and is idempotent', async () => {
    await withLegacyDatabase(async db => {
      const appid = 'wx03dbf50c15cac06f';
      for (const [id, role] of [[1, 'root'], [2, 'admin'], [3, 'admin'], [4, 'manager'], [5, 'user']] as const) {
        await db.insert('ar_user', { id, appid, openid: 'synthetic-admin-rename-' + id, nickname: 'Synthetic account ' + id, role });
      }
      for (const [id, previous_role, next_role] of [[21, 'user', 'admin'], [22, 'admin', 'manager'], [23, 'manager', 'user']] as const) {
        await db.insert('ar_role_audit', { id, actor_user_id: 1, target_user_id: 2, previous_role, next_role, source: 'synthetic-test', reason: 'Original admin history ' + id });
      }
      const accountsBefore = await db.query('SELECT id,appid,openid,nickname,created_at FROM ar_user ORDER BY id');
      const auditsBefore = await db.query('SELECT id,actor_user_id,target_user_id,source,reason,created_at FROM ar_role_audit ORDER BY id');

      await migrate(db); await migrate(db);

      expect((await db.one("SHOW COLUMNS FROM ar_user WHERE Field='role'"))!.Type).toBe("enum('user','manager','adminer','root','developer')");
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(SCHEMA_VERSION);
      expect(await db.query('SELECT id,role FROM ar_user ORDER BY id')).toEqual([{ id: 1, role: 'root' }, { id: 2, role: 'adminer' }, { id: 3, role: 'adminer' }, { id: 4, role: 'manager' }, { id: 5, role: 'user' }]);
      expect(await db.query('SELECT id,appid,openid,nickname,created_at FROM ar_user ORDER BY id')).toEqual(accountsBefore);
      expect(await db.query('SELECT id,actor_user_id,target_user_id,source,reason,created_at FROM ar_role_audit ORDER BY id')).toEqual(auditsBefore);
      expect(await db.query('SELECT id,previous_role,next_role FROM ar_role_audit ORDER BY id')).toEqual([{ id: 21, previous_role: 'user', next_role: 'adminer' }, { id: 22, previous_role: 'adminer', next_role: 'manager' }, { id: 23, previous_role: 'manager', next_role: 'user' }]);
      const root = (await db.one('SELECT id,role FROM ar_user WHERE id=1'))!;
      const adminer = (await db.one('SELECT id,role FROM ar_user WHERE id=2'))!;
      const peer = (await db.one('SELECT id,role FROM ar_user WHERE id=3'))!;
      const manager = (await db.one('SELECT id,role FROM ar_user WHERE id=4'))!;
      expect(hasDeviceManagement(adminer)).toBe(true);
      expect(canManageUsers(adminer)).toBe(true);
      expect(assignableRoles(adminer, manager)).toEqual(['user', 'manager']);
      expect(assignableRoles(adminer, peer)).toEqual([]);
      expect(assignableRoles(adminer, root)).toEqual([]);
      expect(assignableRoles(root, adminer)).toEqual(['user', 'developer', 'manager', 'adminer']);
      const developer = { id: 999, role: 'developer' };
      expect(canUseAdminConsole(developer)).toBe(true);
      expect(() => requireAdminConsole(developer)).not.toThrow();
      expect(() => requireAdminConsole({ role: 'user' })).toThrow();
      expect(hasDeviceManagement(developer)).toBe(false);
      expect(canManageUsers(developer)).toBe(false);
      expect(assignableRoles(adminer, developer)).toEqual([]);
      expect(assignableRoles(developer, manager)).toEqual([]);
      await expect(db.execute("UPDATE ar_user SET role='admin' WHERE id=2")).rejects.toMatchObject({ errno: 1265 });
      expect((await db.one('SELECT role FROM ar_user WHERE id=2'))!.role).toBe('adminer');
      await expect(db.execute("UPDATE ar_user SET role='root' WHERE id=3")).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    }, 6);
  });

  it('resumes a partially renamed schema-6 enum and audits without downgrading existing adminers', async () => {
    await withLegacyDatabase(async db => {
      await db.execute("ALTER TABLE ar_user MODIFY COLUMN role enum('user','manager','admin','root','adminer') NOT NULL DEFAULT 'user'");
      for (const [id, role] of [[1, 'root'], [2, 'admin'], [3, 'adminer'], [4, 'user']] as const) {
        await db.insert('ar_user', { id, appid: 'wx03dbf50c15cac06f', openid: 'synthetic-interrupted-rename-' + id, role });
      }
      await db.insert('ar_role_audit', { id: 31, actor_user_id: 1, target_user_id: 2, previous_role: 'adminer', next_role: 'admin', source: 'synthetic-test', reason: 'Partly renamed synthetic audit' });

      await migrate(db); await migrate(db);

      expect(await db.query('SELECT id,role FROM ar_user ORDER BY id')).toEqual([{ id: 1, role: 'root' }, { id: 2, role: 'adminer' }, { id: 3, role: 'adminer' }, { id: 4, role: 'user' }]);
      expect(await db.query('SELECT id,previous_role,next_role FROM ar_role_audit')).toEqual([{ id: 31, previous_role: 'adminer', next_role: 'adminer' }]);
      expect((await db.one("SHOW COLUMNS FROM ar_user WHERE Field='role'"))!.Type).toBe("enum('user','manager','adminer','root','developer')");
      expect(Number((await db.one('SELECT version FROM ar_schema_meta'))!.version)).toBe(SCHEMA_VERSION);
      await expect(db.insert('ar_user', { appid: 'wx1111111111111111', openid: 'synthetic-retired-role', role: 'admin' })).rejects.toMatchObject({ errno: 1265 });
      await expect(db.execute("UPDATE ar_user SET role='root' WHERE id=4")).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    }, 6);
  });

  it('adds global developers in schema 27 and recovers if the enum change committed before its journal write', async () => {
    await withLegacyDatabase(async db => {
      await migrate(db);
      const journal = 'SELECT version,checksum,applied_ms FROM ar_schema_migration ORDER BY version';
      const baseline = await db.query(journal);
      const expectedChecksum = baseline.find(row => Number(row.version) === 27)?.checksum;
      expect(expectedChecksum).toMatch(/^[a-f0-9]{64}$/);

      // Recreate a schema 26 enum before adding any developer data.
      await db.execute("ALTER TABLE ar_user MODIFY COLUMN role enum('user','manager','adminer','root') NOT NULL DEFAULT 'user'");
      await db.execute('DELETE FROM ar_schema_migration WHERE version>=27');
      await db.execute('UPDATE ar_schema_meta SET version=26');
      const appid = 'wx03dbf50c15cac06f';
      for (const [id, role] of [[1, 'user'], [2, 'manager'], [3, 'adminer'], [4, 'root']] as const) {
        await db.insert('ar_user', { id, appid, openid: 'synthetic-schema26-role-' + id, role });
      }
      const roles = 'SELECT role,role+0 AS ordinal FROM ar_user ORDER BY id';
      const priorRoles = await db.query(roles);
      expect(priorRoles.map(row => Number(row.ordinal))).toEqual([1, 2, 3, 4]);
      await migrate(db);
      expect(await db.query(roles)).toEqual(priorRoles);
      expect(await db.one('SELECT version FROM ar_schema_meta')).toEqual({ version: SCHEMA_VERSION });

      await db.insert('ar_user', { id: 5, appid, openid: 'synthetic-global-developer', role: 'developer', merchant_id: null });
      expect(await db.one('SELECT role,merchant_id,root_singleton FROM ar_user WHERE id=5'))
        .toEqual({ role: 'developer', merchant_id: null, root_singleton: null });
      expect(Number((await db.one('SELECT role+0 AS ordinal FROM ar_user WHERE id=5'))!.ordinal)).toBe(5);
      expect(await db.one('SELECT user_id FROM ar_merchant_membership WHERE user_id=5')).toBeNull();
      await expect(db.execute("UPDATE ar_user SET role='root' WHERE id=5")).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });

      // Leave the expanded enum and developer in place to mimic a committed DDL.
      await db.execute('DELETE FROM ar_schema_migration WHERE version>=27');
      await db.execute('UPDATE ar_schema_meta SET version=26');
      await migrate(db);
      expect(await db.one('SELECT role,merchant_id FROM ar_user WHERE id=5')).toEqual({ role: 'developer', merchant_id: null });
      expect(await db.one('SELECT checksum FROM ar_schema_migration WHERE version=27')).toEqual({ checksum: expectedChecksum });
      const recovered = await db.query(journal);
      expect(recovered.filter(row => Number(row.version) < 27)).toEqual(baseline.filter(row => Number(row.version) < 27));
      await migrate(db);
      expect(await db.query(journal)).toEqual(recovered);
    });
  });
});
