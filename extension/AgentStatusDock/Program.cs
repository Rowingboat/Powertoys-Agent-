// Portions adapted from the Microsoft PowerToys Command Palette extension template.
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License. See THIRD-PARTY-NOTICES.md and
// THIRD-PARTY-NOTICES/Microsoft.PowerToys.LICENSE.txt.

using System;
using System.Threading;
using Microsoft.CommandPalette.Extensions;
using Shmuelie.WinRTServer;
using Shmuelie.WinRTServer.CsWinRT;

namespace AgentStatusDock;

public class Program
{
    [MTAThread]
    public static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "-RegisterProcessAsComServer")
        {
            ComServer server = new();
            ManualResetEvent extensionDisposedEvent = new(false);
            AgentStatusDockExtension extensionInstance = new(extensionDisposedEvent);
            server.RegisterClass<AgentStatusDockExtension, IExtension>(() => extensionInstance);
            server.Start();
            extensionDisposedEvent.WaitOne();
            server.Stop();
            server.UnsafeDispose();
        }
        else
        {
            Console.WriteLine("Not being launched as a Command Palette Extension... exiting.");
        }
    }
}
