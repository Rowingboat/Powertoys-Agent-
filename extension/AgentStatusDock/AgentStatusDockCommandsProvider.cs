// Portions adapted from the Microsoft PowerToys Command Palette extension template.
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License. See THIRD-PARTY-NOTICES.md and
// THIRD-PARTY-NOTICES/Microsoft.PowerToys.LICENSE.txt.

using Microsoft.CommandPalette.Extensions;
using Microsoft.CommandPalette.Extensions.Toolkit;

namespace AgentStatusDock;

public partial class AgentStatusDockCommandsProvider : CommandProvider
{
    private readonly AgentStatusStore _store;
    private readonly AgentDetailPage _detailPage;
    private readonly AgentStatusBandItem _dockItem;
    private readonly ICommandItem[] _commands;
    private readonly ICommandItem _dockBand;

    public AgentStatusDockCommandsProvider()
    {
        DisplayName = "Agent 状态";
        Id = "com.agentstatusdock.extension";
        Icon = IconHelpers.FromRelativePath("Assets\\StoreLogo.png");

        _store = new AgentStatusStore();
        _detailPage = new AgentDetailPage(_store);
        _dockItem = new AgentStatusBandItem(_store, _detailPage);
        // The band holds exactly one item. Its wrapped ListPage is what makes it
        // a single Dock button even though it opens a full detail page.
        _dockBand = new WrappedDockItem([_dockItem], "com.agentstatusdock.band", "Agent 状态");
        _commands =
        [
            new CommandItem(_detailPage)
            {
                Title = "Agent 状态",
                Subtitle = "查看 DSH、Claude Code 等工具的工作状态与详情",
            },
        ];
    }

    public override ICommandItem[] TopLevelCommands() => _commands;

    public override ICommandItem[]? GetDockBands() => [_dockBand];

    public override void Dispose()
    {
        _store.Dispose();
        base.Dispose();
        GC.SuppressFinalize(this);
    }
}
