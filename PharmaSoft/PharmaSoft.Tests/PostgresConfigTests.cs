using Npgsql;
using PharmaSoft.Web.Data;
using Xunit;

namespace PharmaSoft.Tests;

/// <summary>Chuỗi kết nối Postgres: nhận cả URL Neon / Supabase lẫn chuỗi kiểu Npgsql (giá trị thử, không phải database thật).</summary>
public class PostgresConfigTests
{
    [Fact]
    public void NeonUrl_IsConvertedToNpgsqlConnectionString()
    {
        var cs = new NpgsqlConnectionStringBuilder(PostgresDataStore.ToNpgsql("postgresql://demo_user:p%40ss%3Aword@ep-test-123.ap-southeast-1.aws.neon.tech/pharmasoft?sslmode=require"));
        Assert.Equal("ep-test-123.ap-southeast-1.aws.neon.tech", cs.Host);
        Assert.Equal(5432, cs.Port);
        Assert.Equal("pharmasoft", cs.Database);
        Assert.Equal("demo_user", cs.Username);
        Assert.Equal("p@ss:word", cs.Password);        // ký tự đặc biệt trong mật khẩu được giải mã
        Assert.Equal(SslMode.Require, cs.SslMode);
    }

    [Fact]
    public void PostgresSchemeAndCustomPort_AreSupported()
    {
        var cs = new NpgsqlConnectionStringBuilder(PostgresDataStore.ToNpgsql("postgres://u:pw@db.example.com:6543/app"));
        Assert.Equal(6543, cs.Port);
        Assert.Equal(SslMode.Require, cs.SslMode);      // mặc định bắt buộc SSL khi kết nối database trên mạng
    }

    [Fact]
    public void NpgsqlStyleString_IsKeptAsIs()
    {
        const string value = "Host=localhost;Port=5432;Database=pharmasoft;Username=postgres;Password=secret";
        Assert.Equal(value, PostgresDataStore.ToNpgsql(value));
    }
}
