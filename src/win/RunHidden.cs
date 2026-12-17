using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

/// <summary>
/// Headless Windows GUI-subsystem launcher (/target:winexe) that executes a child
/// console process inside a Windows Pseudo Console (ConPTY) while preserving raw
/// redirected stdout/stderr streams and binding the process tree to a Kill-On-Close
/// Job Object.
///
/// Why this exists:
/// When a console-less parent (like an Electron/MCP host) launches a CLI with
/// CREATE_NO_WINDOW and that CLI spawns grandchild console processes without
/// CREATE_NO_WINDOW, Windows allocates a visible conhost/Terminal window for
/// each grandchild (causing a console window to flash on screen).
/// Attaching the child to a headless ConPTY gives the entire process tree an
/// inherited headless console so zero visible windows can ever be created.
/// </summary>
internal static class RunHidden
{
    private const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint STARTF_USESHOWWINDOW = 0x00000001;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const short SW_HIDE = 0;
    private const uint HANDLE_FLAG_INHERIT = 0x00000001;
    private const uint INFINITE = 0xFFFFFFFF;
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    private const uint GENERIC_ALL = 0x10000000;
    private static readonly IntPtr PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = new IntPtr(0x00020016);

    [StructLayout(LayoutKind.Sequential)]
    private struct COORD
    {
        public short X;
        public short Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SECURITY_ATTRIBUTES
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        [MarshalAs(UnmanagedType.Bool)]
        public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFO
    {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct STARTUPINFOEX
    {
        public STARTUPINFO StartupInfo;
        public IntPtr lpAttributeList;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROCESS_INFORMATION
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern int CreatePseudoConsole(COORD size, IntPtr hInput, IntPtr hOutput, uint dwFlags, out IntPtr phPC);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void ClosePseudoConsole(IntPtr hPC);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreatePipe(out IntPtr hReadPipe, out IntPtr hWritePipe, ref SECURITY_ATTRIBUTES lpPipeAttributes, uint nSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool InitializeProcThreadAttributeList(IntPtr lpAttributeList, int dwAttributeCount, int dwFlags, ref IntPtr lpSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool UpdateProcThreadAttribute(IntPtr lpAttributeList, uint dwFlags, IntPtr Attribute, IntPtr lpValue, IntPtr cbSize, IntPtr lpPreviousValue, IntPtr lpReturnSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern void DeleteProcThreadAttributeList(IntPtr lpAttributeList);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateProcessW(
        string lpApplicationName,
        StringBuilder lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        [MarshalAs(UnmanagedType.Bool)] bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFOEX lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr hThread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObjectW(IntPtr lpJobAttributes, string lpName);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateDesktopW(
        string lpszDesktop,
        IntPtr lpszDevice,
        IntPtr pDevmode,
        uint dwFlags,
        uint dwDesiredAccess,
        IntPtr lpsa);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseDesktop(IntPtr hDesktop);

    private static string QuoteArg(string arg)
    {
        if (string.IsNullOrEmpty(arg)) return "\"\"";
        bool needsQuotes = false;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == ' ' || c == '\t' || c == '"' || c == '\n' || c == '\v')
            {
                needsQuotes = true;
                break;
            }
        }
        if (!needsQuotes) return arg;

        var sb = new StringBuilder();
        sb.Append('"');
        int backslashes = 0;
        for (int i = 0; i < arg.Length; i++)
        {
            char c = arg[i];
            if (c == '\\')
            {
                backslashes++;
            }
            else if (c == '"')
            {
                sb.Append('\\', backslashes * 2 + 1);
                sb.Append('"');
                backslashes = 0;
            }
            else
            {
                if (backslashes > 0)
                {
                    sb.Append('\\', backslashes);
                    backslashes = 0;
                }
                sb.Append(c);
            }
        }
        if (backslashes > 0)
        {
            sb.Append('\\', backslashes * 2);
        }
        sb.Append('"');
        return sb.ToString();
    }

    private static IntPtr CreateKillOnCloseJob()
    {
        IntPtr hJob = CreateJobObjectW(IntPtr.Zero, null);
        if (hJob == IntPtr.Zero) return IntPtr.Zero;

        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        int len = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr ptr = Marshal.AllocHGlobal(len);
        try
        {
            Marshal.StructureToPtr(info, ptr, false);
            if (!SetInformationJobObject(hJob, JobObjectExtendedLimitInformation, ptr, (uint)len))
            {
                CloseHandle(hJob);
                return IntPtr.Zero;
            }
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
        return hJob;
    }

    private static Thread StartPipePump(IntPtr readHandle, Stream targetStream)
    {
        var thread = new Thread(() =>
        {
            try
            {
                using (var safe = new SafeFileHandle(readHandle, true))
                using (var fs = new FileStream(safe, FileAccess.Read, 4096, false))
                {
                    byte[] buffer = new byte[4096];
                    int read;
                    while ((read = fs.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        if (targetStream != null)
                        {
                            targetStream.Write(buffer, 0, read);
                            targetStream.Flush();
                        }
                    }
                }
            }
            catch
            {
                // Pipe closed on process exit
            }
        });
        thread.IsBackground = true;
        thread.Start();
        return thread;
    }

    public static int Main(string[] args)
    {
        if (args == null || args.Length < 1)
        {
            Console.Error.WriteLine("Usage: run-hidden.exe <executable> [args...]");
            return 2;
        }

        // Ensure agy CLI never spawns its background auto-updater child process
        // (which can trigger Windows 11 Default Terminal COM handoff onto the main desktop).
        Environment.SetEnvironmentVariable("AGY_CLI_DISABLE_AUTO_UPDATE", "true");

        var cmdBuilder = new StringBuilder();
        for (int i = 0; i < args.Length; i++)
        {
            if (i > 0) cmdBuilder.Append(' ');
            cmdBuilder.Append(QuoteArg(args[i]));
        }

        IntPtr ptyInRead = IntPtr.Zero, ptyInWrite = IntPtr.Zero;
        IntPtr ptyOutRead = IntPtr.Zero, ptyOutWrite = IntPtr.Zero;
        IntPtr stdInRead = IntPtr.Zero, stdInWrite = IntPtr.Zero;
        IntPtr stdOutRead = IntPtr.Zero, stdOutWrite = IntPtr.Zero;
        IntPtr stdErrRead = IntPtr.Zero, stdErrWrite = IntPtr.Zero;
        IntPtr hPC = IntPtr.Zero;
        IntPtr attrList = IntPtr.Zero;
        IntPtr hJob = IntPtr.Zero;
        IntPtr hDesktop = IntPtr.Zero;
        var pi = new PROCESS_INFORMATION();

        try
        {
            var saNonInherit = new SECURITY_ATTRIBUTES
            {
                nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
                lpSecurityDescriptor = IntPtr.Zero,
                bInheritHandle = false
            };

            var saInherit = new SECURITY_ATTRIBUTES
            {
                nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES)),
                lpSecurityDescriptor = IntPtr.Zero,
                bInheritHandle = true
            };

            // ConPTY pipes (non-inheritable; CreatePseudoConsole duplicates them internally)
            if (!CreatePipe(out ptyInRead, out ptyInWrite, ref saNonInherit, 0) ||
                !CreatePipe(out ptyOutRead, out ptyOutWrite, ref saNonInherit, 0))
            {
                Console.Error.WriteLine("CreatePipe (ConPTY) failed: " + Marshal.GetLastWin32Error());
                return 3;
            }

            // Redirected stdio pipes (child ends inheritable, parent ends non-inheritable)
            if (!CreatePipe(out stdInRead, out stdInWrite, ref saInherit, 0) ||
                !CreatePipe(out stdOutRead, out stdOutWrite, ref saInherit, 0) ||
                !CreatePipe(out stdErrRead, out stdErrWrite, ref saInherit, 0))
            {
                Console.Error.WriteLine("CreatePipe (stdio) failed: " + Marshal.GetLastWin32Error());
                return 3;
            }

            SetHandleInformation(stdInWrite, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(stdOutRead, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(stdErrRead, HANDLE_FLAG_INHERIT, 0);

            // Close stdin write immediately so child sees EOF on stdin
            CloseHandle(stdInWrite);
            stdInWrite = IntPtr.Zero;

            var size = new COORD { X = 120, Y = 30 };
            int hr = CreatePseudoConsole(size, ptyInRead, ptyOutWrite, 0, out hPC);
            if (hr != 0)
            {
                Console.Error.WriteLine("CreatePseudoConsole failed: 0x" + hr.ToString("X"));
                return 4;
            }

            // Close PTY handles now duplicated into ConPTY
            CloseHandle(ptyInRead); ptyInRead = IntPtr.Zero;
            CloseHandle(ptyOutWrite); ptyOutWrite = IntPtr.Zero;

            IntPtr lpSize = IntPtr.Zero;
            InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref lpSize);
            attrList = Marshal.AllocHGlobal(lpSize);
            if (!InitializeProcThreadAttributeList(attrList, 1, 0, ref lpSize))
            {
                Console.Error.WriteLine("InitializeProcThreadAttributeList failed: " + Marshal.GetLastWin32Error());
                return 5;
            }

            if (!UpdateProcThreadAttribute(
                    attrList,
                    0,
                    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
                    hPC,
                    new IntPtr(IntPtr.Size),
                    IntPtr.Zero,
                    IntPtr.Zero))
            {
                Console.Error.WriteLine("UpdateProcThreadAttribute failed: " + Marshal.GetLastWin32Error());
                return 5;
            }

            string hiddenDeskName = "QM_Hidden_" + Guid.NewGuid().ToString("N");
            hDesktop = CreateDesktopW(hiddenDeskName, IntPtr.Zero, IntPtr.Zero, 0, GENERIC_ALL, IntPtr.Zero);

            var siEx = new STARTUPINFOEX();
            siEx.StartupInfo.cb = Marshal.SizeOf(typeof(STARTUPINFOEX));
            if (hDesktop != IntPtr.Zero)
            {
                siEx.StartupInfo.lpDesktop = hiddenDeskName;
            }
            siEx.StartupInfo.dwFlags = STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES;
            siEx.StartupInfo.wShowWindow = SW_HIDE;
            siEx.StartupInfo.hStdInput = stdInRead;
            siEx.StartupInfo.hStdOutput = stdOutWrite;
            siEx.StartupInfo.hStdError = stdErrWrite;
            siEx.lpAttributeList = attrList;

            hJob = CreateKillOnCloseJob();

            bool created = CreateProcessW(
                null,
                cmdBuilder,
                IntPtr.Zero,
                IntPtr.Zero,
                true,
                EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED,
                IntPtr.Zero,
                null,
                ref siEx,
                out pi);

            if (!created)
            {
                Console.Error.WriteLine("CreateProcessW failed: " + Marshal.GetLastWin32Error());
                return 6;
            }

            if (hJob != IntPtr.Zero)
            {
                AssignProcessToJobObject(hJob, pi.hProcess);
            }

            ResumeThread(pi.hThread);

            // Close child stdio ends in parent so EOF triggers cleanly
            CloseHandle(stdInRead); stdInRead = IntPtr.Zero;
            CloseHandle(stdOutWrite); stdOutWrite = IntPtr.Zero;
            CloseHandle(stdErrWrite); stdErrWrite = IntPtr.Zero;

            Stream parentOut = Console.OpenStandardOutput();
            Stream parentErr = Console.OpenStandardError();

            // Drain stdout, stderr, and ConPTY output concurrently
            Thread outThread = StartPipePump(stdOutRead, parentOut); stdOutRead = IntPtr.Zero;
            Thread errThread = StartPipePump(stdErrRead, parentErr); stdErrRead = IntPtr.Zero;
            Thread ptyThread = StartPipePump(ptyOutRead, null); ptyOutRead = IntPtr.Zero;

            WaitForSingleObject(pi.hProcess, INFINITE);

            uint exitCode = 0;
            GetExitCodeProcess(pi.hProcess, out exitCode);

            // Terminate any lingering grandchild MCP processes spawned by the CLI
            if (hJob != IntPtr.Zero)
            {
                CloseHandle(hJob);
                hJob = IntPtr.Zero;
            }

            // Close ConPTY so ptyThread exits cleanly
            if (hPC != IntPtr.Zero)
            {
                ClosePseudoConsole(hPC);
                hPC = IntPtr.Zero;
            }
            if (ptyInWrite != IntPtr.Zero)
            {
                CloseHandle(ptyInWrite);
                ptyInWrite = IntPtr.Zero;
            }

            outThread.Join(2000);
            errThread.Join(2000);
            ptyThread.Join(500);

            parentOut.Flush();
            parentErr.Flush();

            return (int)exitCode;
        }
        finally
        {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
            if (hJob != IntPtr.Zero) CloseHandle(hJob);
            if (hPC != IntPtr.Zero) ClosePseudoConsole(hPC);
            if (hDesktop != IntPtr.Zero) CloseDesktop(hDesktop);
            if (attrList != IntPtr.Zero)
            {
                DeleteProcThreadAttributeList(attrList);
                Marshal.FreeHGlobal(attrList);
            }
            if (ptyInRead != IntPtr.Zero) CloseHandle(ptyInRead);
            if (ptyInWrite != IntPtr.Zero) CloseHandle(ptyInWrite);
            if (ptyOutRead != IntPtr.Zero) CloseHandle(ptyOutRead);
            if (ptyOutWrite != IntPtr.Zero) CloseHandle(ptyOutWrite);
            if (stdInRead != IntPtr.Zero) CloseHandle(stdInRead);
            if (stdInWrite != IntPtr.Zero) CloseHandle(stdInWrite);
            if (stdOutRead != IntPtr.Zero) CloseHandle(stdOutRead);
            if (stdOutWrite != IntPtr.Zero) CloseHandle(stdOutWrite);
            if (stdErrRead != IntPtr.Zero) CloseHandle(stdErrRead);
            if (stdErrWrite != IntPtr.Zero) CloseHandle(stdErrWrite);
        }
    }
}
