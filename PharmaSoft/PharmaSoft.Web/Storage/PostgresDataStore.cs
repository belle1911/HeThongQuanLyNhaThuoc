using Npgsql;

namespace PharmaSoft.Web.Data;

/// <summary>
/// Lưu dữ liệu vào PostgreSQL (vd Neon / Supabase miễn phí) để không mất khi server Render ngủ, khởi động lại hay deploy.
/// - Bảng app_collections: mỗi collection một dòng, JSON lưu nguyên văn (kiểu text) để phiên bản dữ liệu (If-Match / 409) không bị lệch.
/// - Bảng app_audit: nhật ký thay đổi (/api/audit).
/// Bật bằng Storage:Provider=Postgres và ConnectionStrings:Postgres (hoặc biến môi trường DATABASE_URL dạng postgres://...).
/// </summary>
public sealed class PostgresDataStore : IDataStore, IAsyncDisposable
{
    private readonly NpgsqlDataSource _db;
    public string Name => "Postgres";

    public PostgresDataStore(string connectionString) => _db = NpgsqlDataSource.Create(ToNpgsql(connectionString));

    /// <summary>Nhận cả chuỗi kiểu Npgsql (Host=...;) lẫn URL postgres://user:pass@host/db?sslmode=require mà Neon/Supabase cung cấp.</summary>
    public static string ToNpgsql(string value)
    {
        value = value.Trim();
        if (!value.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase) && !value.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase)) return value;
        var uri = new Uri(value);
        var userInfo = uri.UserInfo.Split(':', 2);
        var b = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.Port > 0 ? uri.Port : 5432,
            Database = uri.AbsolutePath.Trim('/'),
            Username = Uri.UnescapeDataString(userInfo[0]),
            Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : null,
            SslMode = SslMode.Require,
        };
        foreach (var part in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var kv = part.Split('=', 2);
            if (kv.Length == 2 && kv[0].Equals("sslmode", StringComparison.OrdinalIgnoreCase) && Enum.TryParse<SslMode>(kv[1].Replace("-", ""), true, out var mode)) b.SslMode = mode;
        }
        return b.ConnectionString;
    }

    public async Task InitAsync()
    {
        await using var cmd = _db.CreateCommand("""
            CREATE TABLE IF NOT EXISTS app_collections (
                name        TEXT PRIMARY KEY,
                data        TEXT NOT NULL,
                updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_by  TEXT
            );
            CREATE TABLE IF NOT EXISTS app_audit (
                id          BIGSERIAL PRIMARY KEY,
                at          TIMESTAMP NOT NULL,
                actor       TEXT NOT NULL,
                action      TEXT NOT NULL,
                collection  TEXT NOT NULL,
                entity_id   TEXT,
                summary     TEXT,
                old_value   TEXT,
                new_value   TEXT
            );
            CREATE INDEX IF NOT EXISTS app_audit_collection ON app_audit (collection, id DESC);
            """);
        await cmd.ExecuteNonQueryAsync();
    }

    public async Task<IReadOnlyDictionary<string, string>> GetAllAsync()
    {
        var result = new Dictionary<string, string>();
        await using var cmd = _db.CreateCommand("SELECT name, data FROM app_collections");
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync()) result[r.GetString(0)] = r.GetString(1);
        return result;
    }

    public async Task<string?> GetAsync(string name)
    {
        await using var cmd = _db.CreateCommand("SELECT data FROM app_collections WHERE name = $1");
        cmd.Parameters.AddWithValue(name);
        return await cmd.ExecuteScalarAsync() as string;
    }

    public async Task SaveAsync(string name, string json, string actor, IReadOnlyList<AuditEntry> audit)
    {
        await using var conn = await _db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        await using (var cmd = new NpgsqlCommand("""
            INSERT INTO app_collections (name, data, updated_at, updated_by) VALUES ($1, $2, now(), $3)
            ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = now(), updated_by = EXCLUDED.updated_by
            """, conn, tx))
        {
            cmd.Parameters.AddWithValue(name);
            cmd.Parameters.AddWithValue(json);
            cmd.Parameters.AddWithValue(actor);
            await cmd.ExecuteNonQueryAsync();
        }
        if (audit.Count > 0)
        {
            var at = DateTime.Now;
            var batch = new NpgsqlBatch(conn, tx);
            foreach (var a in audit)
            {
                var c = new NpgsqlBatchCommand("INSERT INTO app_audit (at, actor, action, collection, entity_id, summary, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)");
                c.Parameters.AddWithValue(at);
                c.Parameters.AddWithValue(actor);
                c.Parameters.AddWithValue(a.Action);
                c.Parameters.AddWithValue(a.Collection);
                c.Parameters.AddWithValue((object?)a.EntityId ?? DBNull.Value);
                c.Parameters.AddWithValue((object?)a.Summary ?? DBNull.Value);
                c.Parameters.AddWithValue((object?)a.OldValue ?? DBNull.Value);
                c.Parameters.AddWithValue((object?)a.NewValue ?? DBNull.Value);
                batch.BatchCommands.Add(c);
            }
            await batch.ExecuteNonQueryAsync();
        }
        await tx.CommitAsync();
    }

    public async Task<IReadOnlyList<AuditRow>> GetAuditAsync(int limit, string? collection)
    {
        var rows = new List<AuditRow>();
        await using var cmd = _db.CreateCommand(collection == null
            ? "SELECT id, at, actor, action, collection, entity_id, summary, old_value, new_value FROM app_audit ORDER BY id DESC LIMIT $1"
            : "SELECT id, at, actor, action, collection, entity_id, summary, old_value, new_value FROM app_audit WHERE collection = $2 OR collection LIKE $2 || '.%' ORDER BY id DESC LIMIT $1");
        cmd.Parameters.AddWithValue(Math.Clamp(limit, 1, 5000));
        if (collection != null) cmd.Parameters.AddWithValue(collection);
        await using var r = await cmd.ExecuteReaderAsync();
        while (await r.ReadAsync())
            rows.Add(new AuditRow
            {
                Id = r.GetInt64(0), At = r.GetDateTime(1).ToString("yyyy-MM-ddTHH:mm:ss"), Actor = r.GetString(2), Action = r.GetString(3), Collection = r.GetString(4),
                EntityId = r.IsDBNull(5) ? null : r.GetString(5), Summary = r.IsDBNull(6) ? null : r.GetString(6),
                OldValue = r.IsDBNull(7) ? null : r.GetString(7), NewValue = r.IsDBNull(8) ? null : r.GetString(8),
            });
        return rows;
    }

    public async Task DeleteAsync(string name)
    {
        await using var cmd = _db.CreateCommand("DELETE FROM app_collections WHERE name = $1");
        cmd.Parameters.AddWithValue(name);
        await cmd.ExecuteNonQueryAsync();
    }

    public ValueTask DisposeAsync() => _db.DisposeAsync();
}
