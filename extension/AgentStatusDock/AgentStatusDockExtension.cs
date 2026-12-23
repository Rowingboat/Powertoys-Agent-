// Portions adapted from the Microsoft PowerToys Command Palette extension template.
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License. See THIRD-PARTY-NOTICES.md and
// THIRD-PARTY-NOTICES/Microsoft.PowerToys.LICENSE.txt.

using System;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.CommandPalette.Extensions;

namespace AgentStatusDock;

[Guid("D0D4BFCF-6DC2-4EFE-89DF-8A8EB66ED13F")]
public sealed partial class AgentStatusDockExtension : IExtension, IDisposable
{
    private readonly ManualResetEvent _extensionDisposedEvent;
    private readonly AgentStatusDockCommandsProvider _provider = new();

    public AgentStatusDockExtension(ManualResetEvent extensionDisposedEvent)
    {
        _extensionDisposedEvent = extensionDisposedEvent;
    }

    public object? GetProvider(ProviderType providerType)
    {
        return providerType switch
        {
            ProviderType.Commands => _provider,
            _ => null,
        };
    }

    public void Dispose() => _extensionDisposedEvent.Set();
}
