using Microsoft.CommandPalette.Extensions.Toolkit;

namespace AgentStatusDock;

/// <summary>
/// The single row that lives in the Dock. It only shows the selected provider,
/// no matter how many snapshot files exist.
/// </summary>
internal sealed class AgentStatusBandItem : ListItem
{
    private readonly AgentStatusStore _store;
    private string _lastTitle = string.Empty;
    private string _lastSubtitle = string.Empty;
    private string _lastGlyph = string.Empty;

    public AgentStatusBandItem(AgentStatusStore store, AgentDetailPage detailPage)
        : base(detailPage)
    {
        _store = store;
        Title = "Agent 状态";
        Subtitle = "正在读取状态…";
        Icon = new IconInfo(StatusText.Glyph("offline"));
        _store.Changed += Refresh;
        Refresh();
    }

    private void Refresh()
    {
        var view = _store.GetDisplayedView();
        if (view is null) return;
        var presentation = StatusText.ForDock(view);
        if (!string.Equals(_lastTitle, presentation.Title, StringComparison.Ordinal))
        {
            _lastTitle = presentation.Title;
            Title = presentation.Title;
        }
        if (!string.Equals(_lastSubtitle, presentation.Subtitle, StringComparison.Ordinal))
        {
            _lastSubtitle = presentation.Subtitle;
            Subtitle = presentation.Subtitle;
        }
        if (!string.Equals(_lastGlyph, presentation.Glyph, StringComparison.Ordinal))
        {
            _lastGlyph = presentation.Glyph;
            Icon = new IconInfo(presentation.Glyph);
        }
    }
}
