namespace PharmaSoft.Web.Data.Relational;

/// <summary>
/// Gộp các yêu cầu đồng bộ: lưu dồn dập (vd: bán hàng liên tục) chỉ chạy đồng bộ ít lần, không bao giờ chạy chồng,
/// và luôn có một lần chạy sau yêu cầu cuối cùng. Lỗi của một lần chạy được báo qua onError, không làm dừng bộ gộp.
/// </summary>
public sealed class SyncScheduler : IDisposable
{
    private readonly Func<Task> _work;
    private readonly TimeSpan _delay;
    private readonly Action<Exception> _onError;
    private readonly object _gate = new();
    private readonly CancellationTokenSource _stop = new();
    private bool _dirty, _running;
    private Task _loop = Task.CompletedTask;

    public SyncScheduler(Func<Task> work, TimeSpan delay, Action<Exception> onError)
    {
        _work = work;
        _delay = delay;
        _onError = onError;
    }

    /// <summary>Yêu cầu đồng bộ. Các yêu cầu trong khoảng chờ được gộp làm một.</summary>
    public void Request()
    {
        lock (_gate)
        {
            _dirty = true;
            if (_running || _stop.IsCancellationRequested) return;
            _running = true;
            _loop = Task.Run(LoopAsync);
        }
    }

    /// <summary>Chờ tới khi không còn yêu cầu nào đang chờ hoặc đang chạy.</summary>
    public async Task WaitIdleAsync()
    {
        while (true)
        {
            Task loop;
            lock (_gate) { if (!_running) return; loop = _loop; }
            await loop;
        }
    }

    private async Task LoopAsync()
    {
        while (true)
        {
            try { await Task.Delay(_delay, _stop.Token); }
            catch (OperationCanceledException) { lock (_gate) _running = false; return; }
            lock (_gate)
            {
                if (!_dirty) { _running = false; return; }
                _dirty = false;
            }
            try { await _work(); }
            catch (Exception ex) { _onError(ex); }
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        _stop.Dispose();
    }
}
