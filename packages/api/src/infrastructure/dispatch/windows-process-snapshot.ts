// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Sumit Patel

// Tool Help supplies parent IDs without WMI. A creation time newer than the snapshot
// boundary cannot identify the PID that supplied the parent ID.
export const WINDOWS_PROCESS_SNAPSHOT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class ProcessSnapshot {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry {
        public uint Size, Usage, Pid;
        public UIntPtr DefaultHeapId;
        public uint ModuleId, Threads, ParentPid;
        public int BasePriority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string ExeFile;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint pid);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32First(SafeFileHandle snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool Process32Next(SafeFileHandle snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll")]
    private static extern void GetSystemTimePreciseAsFileTime(out long time);

    [DllImport("kernel32.dll")]
    private static extern SafeFileHandle OpenProcess(uint access, bool inherit, uint pid);

    [DllImport("kernel32.dll")]
    private static extern bool GetProcessTimes(SafeFileHandle process, out long created,
        out long exited, out long kernel, out long user);

    public static void Write() {
        const uint SnapshotProcess = 0x00000002;
        const uint QueryLimitedInformation = 0x1000;
        const int NoMoreFiles = 18;
        long boundary;
        GetSystemTimePreciseAsFileTime(out boundary);
        using (var snapshot = CreateToolhelp32Snapshot(SnapshotProcess, 0)) {
            if (snapshot.IsInvalid) throw new Win32Exception();
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (!Process32First(snapshot, ref entry)) throw new Win32Exception();
            do {
                using (var process = OpenProcess(QueryLimitedInformation, false, entry.Pid)) {
                    long created, exited, kernel, user;
                    if (process.IsInvalid || !GetProcessTimes(process, out created, out exited, out kernel, out user))
                        continue;
                    if (created > boundary)
                        throw new InvalidOperationException("Process creation time postdates the snapshot boundary");
                    long millis = DateTimeOffset.FromFileTime(created).ToUnixTimeMilliseconds();
                    Console.WriteLine("{0} {1} {2}", entry.Pid, entry.ParentPid, millis);
                }
            } while (Process32Next(snapshot, ref entry));
            int error = Marshal.GetLastWin32Error();
            if (error != NoMoreFiles) throw new Win32Exception(error);
        }
    }
}
'@
[ProcessSnapshot]::Write()
`;
