<# 
Minimal native window interaction helper for TBAi packaged G1 verification.
No dependencies. Uses Win32 SendInput / window APIs from PowerShell (built-in).
Input:  JSON on stdin or -InputJson.
Output: JSON on stdout.

Actions:
  window-state    -> reports window rect/placement/foreground
  drag            -> real mouse drag from css point A to B
  double-click    -> real double click at css point
  click           -> real click at css point
  key-chord       -> real key chord (e.g. ["ctrl","e"])
  restore         -> restore window (cleanup)
  ensure-foreground -> foreground the window

All css points are converted to physical screen pixels using the window client
origin and the actual ratio (clientPhysical / innerCss). No hardcoded percentages.
#>
param(
  [string]$InputJson
)

$ErrorActionPreference = 'Stop'

if (-not $InputJson) {
  $InputJson = [Console]::In.ReadToEnd()
}
$req = $InputJson | ConvertFrom-Json

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class NativeWin {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT {
    public uint length;
    public uint flags;
    public uint showCmd;
    public POINT ptMinPosition;
    public POINT ptMaxPosition;
    public RECT rcNormalPosition;
  }

  [StructLayout(LayoutKind.Sequential)] public struct INPUT {
    public uint type;
    public INPUTUNION U;
  }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  public const uint INPUT_MOUSE = 0;
  public const uint INPUT_KEYBOARD = 1;
  public const uint MOUSEEVENTF_MOVE = 0x0001;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint SW_RESTORE = 9;
  public const uint SW_SHOW = 5;
  public const uint SW_SHOWNORMAL = 1;

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, uint nCmdShow);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);
  public const uint GW_OWNER = 4;
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  public static INPUT MouseInput(uint flags, int dx, int dy) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.U.mi.dx = dx;
    input.U.mi.dy = dy;
    input.U.mi.mouseData = 0;
    input.U.mi.dwFlags = flags;
    input.U.mi.time = 0;
    input.U.mi.dwExtraInfo = IntPtr.Zero;
    return input;
  }
  public static INPUT KeyInput(ushort vk, bool up) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.U.ki.wVk = vk;
    input.U.ki.wScan = 0;
    input.U.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0;
    input.U.ki.time = 0;
    input.U.ki.dwExtraInfo = IntPtr.Zero;
    return input;
  }
  public static uint Send(INPUT[] inputs) {
    return SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
  }
}
"@

[NativeWin]::SetProcessDPIAware() | Out-Null

function Get-WindowByTitle([string]$title) {
  $script:found = [IntPtr]::Zero
  $cb = {
    param($hwnd, $lparam)
    if (-not [NativeWin]::IsWindowVisible($hwnd)) { return $true }
    $len = [NativeWin]::GetWindowTextLength($hwnd)
    if ($len -le 0) { return $true }
    $sb = New-Object System.Text.StringBuilder ($len + 1)
    [NativeWin]::GetWindowText($hwnd, $sb, $sb.Capacity) | Out-Null
    if ($sb.ToString() -eq $title) {
      # Prefer a top-level owned window (no owner) when possible.
      $owner = [NativeWin]::GetWindow($hwnd, [NativeWin]::GW_OWNER)
      if ($owner -eq [IntPtr]::Zero -or $script:found -eq [IntPtr]::Zero) { $script:found = $hwnd }
      if ($owner -eq [IntPtr]::Zero) { return $false }
    }
    return $true
  }
  $delegate = [NativeWin+EnumWindowsProc]$cb
  [NativeWin]::EnumWindows($delegate, [IntPtr]::Zero) | Out-Null
  return $script:found
}

function Read-WindowState([IntPtr]$hwnd) {
  $rect = New-Object NativeWin+RECT
  [NativeWin]::GetWindowRect($hwnd, [ref]$rect) | Out-Null
  $client = New-Object NativeWin+RECT
  [NativeWin]::GetClientRect($hwnd, [ref]$client) | Out-Null
  $origin = New-Object NativeWin+POINT
  $origin.X = 0; $origin.Y = 0
  [NativeWin]::ClientToScreen($hwnd, [ref]$origin) | Out-Null
  $pl = New-Object NativeWin+WINDOWPLACEMENT
  $pl.length = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf($pl)
  [NativeWin]::GetWindowPlacement($hwnd, [ref]$pl) | Out-Null
  $fg = [NativeWin]::GetForegroundWindow()
  $cursor = New-Object NativeWin+POINT
  [NativeWin]::GetCursorPos([ref]$cursor) | Out-Null
  return [ordered]@{
    hwnd = [string]$hwnd
    foreground = ($fg -eq $hwnd)
    foregroundHwnd = [string]$fg
    minimized = [bool][NativeWin]::IsIconic($hwnd)
    maximized = [bool][NativeWin]::IsZoomed($hwnd)
    showCmd = [uint32]$pl.showCmd
    rect = [ordered]@{ left = $rect.Left; top = $rect.Top; right = $rect.Right; bottom = $rect.Bottom; width = ($rect.Right - $rect.Left); height = ($rect.Bottom - $rect.Top) }
    client = [ordered]@{ width = ($client.Right - $client.Left); height = ($client.Bottom - $client.Top); originX = $origin.X; originY = $origin.Y }
    cursor = [ordered]@{ x = $cursor.X; y = $cursor.Y }
  }
}

function Ensure-Foreground([IntPtr]$hwnd) {
  if ([NativeWin]::IsIconic($hwnd)) { [NativeWin]::ShowWindow($hwnd, 9) | Out-Null; Start-Sleep -Milliseconds 150 }
  [NativeWin]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 120
  $fg = [NativeWin]::GetForegroundWindow()
  if ($fg -ne $hwnd) {
    [NativeWin]::ShowWindow($hwnd, 5) | Out-Null
    [NativeWin]::SetForegroundWindow($hwnd) | Out-Null
    Start-Sleep -Milliseconds 120
  }
  $ok = ([NativeWin]::GetForegroundWindow() -eq $hwnd)
  if (-not $ok) {
    $actual = [string][NativeWin]::GetForegroundWindow()
    throw "target window is not foreground (expected hwnd=$hwnd actual=$actual)"
  }
  return $true
}

function Css-To-Screen([IntPtr]$hwnd, [double]$cssX, [double]$cssY, [double]$innerWidth, [double]$innerHeight) {
  $state = Read-WindowState $hwnd
  $cw = [double]$state.client.width
  $ch = [double]$state.client.height
  $iw = [double]$innerWidth
  $ih = [double]$innerHeight
  if ($iw -le 0 -or $ih -le 0) { throw "innerWidth/innerHeight must be > 0" }
  $sx = [double]$state.client.originX + ($cssX * $cw / $iw)
  $sy = [double]$state.client.originY + ($cssY * $ch / $ih)
  return [ordered]@{ x = [int][Math]::Round($sx); y = [int][Math]::Round($sy); scaleX = ($cw / $iw); scaleY = ($ch / $ih); client = $state.client }
}

function Send-MouseMove([int]$x, [int]$y) {
  [NativeWin]::SetCursorPos($x, $y) | Out-Null
}
function Send-MouseDown() {
  [NativeWin]::Send(@([NativeWin]::MouseInput([NativeWin]::MOUSEEVENTF_LEFTDOWN, 0, 0))) | Out-Null
}
function Send-MouseUp() {
  [NativeWin]::Send(@([NativeWin]::MouseInput([NativeWin]::MOUSEEVENTF_LEFTUP, 0, 0))) | Out-Null
}
function Send-ClickAt([int]$x, [int]$y) {
  Send-MouseMove $x $y
  Start-Sleep -Milliseconds 40
  Send-MouseDown
  Start-Sleep -Milliseconds 40
  Send-MouseUp
}
function Send-DoubleClickAt([int]$x, [int]$y) {
  Send-MouseMove $x $y
  Start-Sleep -Milliseconds 40
  Send-MouseDown; Start-Sleep -Milliseconds 30; Send-MouseUp
  Start-Sleep -Milliseconds 60
  Send-MouseDown; Start-Sleep -Milliseconds 30; Send-MouseUp
}

function Get-Vk([string]$key) {
  $k = $key.ToLowerInvariant()
  switch ($k) {
    'ctrl' { return 0x11 }
    'control' { return 0x11 }
    'shift' { return 0x10 }
    'alt' { return 0x12 }
    'enter' { return 0x0D }
    'escape' { return 0x1B }
    'tab' { return 0x09 }
    default {
      if ($k.Length -eq 1) {
        $ch = [int][char]$k.ToUpperInvariant()
        if (($ch -ge 0x30 -and $ch -le 0x5A)) { return [uint16]$ch }
      }
      throw "unsupported key: $key"
    }
  }
}

function Send-Chord([string[]]$keys) {
  $vks = @($keys | ForEach-Object { Get-Vk $_ })
  $pressed = @()
  try {
    foreach ($vk in $vks) {
      [NativeWin]::Send(@([NativeWin]::KeyInput([uint16]$vk, $false))) | Out-Null
      $pressed += [uint16]$vk
      Start-Sleep -Milliseconds 20
    }
    Start-Sleep -Milliseconds 40
  } finally {
    # Release every key we attempted/pressed (reverse order). Defensive: also
    # release keys not recorded as pressed in case send threw after OS press.
    $rev = @($vks); [array]::Reverse($rev)
    foreach ($vk in $rev) {
      try { [NativeWin]::Send(@([NativeWin]::KeyInput([uint16]$vk, $true))) | Out-Null } catch { }
      Start-Sleep -Milliseconds 10
    }
  }
}

try {
  $title = [string]$req.title
  if (-not $title) { $title = 'TBAi' }
  $hwnd = Get-WindowByTitle $title
  if ($hwnd -eq [IntPtr]::Zero) {
    @{ ok = $false; error = "window not found: $title" } | ConvertTo-Json -Compress -Depth 8
    exit 2
  }

  $action = [string]$req.action
  $result = [ordered]@{ ok = $true; action = $action; title = $title }

  switch ($action) {
    'window-state' {
      $result.state = Read-WindowState $hwnd
    }
    'restore' {
      [NativeWin]::ShowWindow($hwnd, 9) | Out-Null
      Start-Sleep -Milliseconds 200
      $result.state = Read-WindowState $hwnd
    }
    'ensure-foreground' {
      $fg = Ensure-Foreground $hwnd
      $result.foreground = $fg
      $result.state = Read-WindowState $hwnd
    }
    'click' {
      $fg = Ensure-Foreground $hwnd
      $pt = Css-To-Screen $hwnd ([double]$req.x) ([double]$req.y) ([double]$req.innerWidth) ([double]$req.innerHeight)
      $mouseDown = $false
      try {
        Send-MouseMove $pt.x $pt.y
        Start-Sleep -Milliseconds 40
        Send-MouseDown
        $mouseDown = $true
        Start-Sleep -Milliseconds 40
      } finally {
        if ($mouseDown) { try { Send-MouseUp } catch { } }
      }
      Start-Sleep -Milliseconds 120
      $result.foreground = $fg
      $result.point = $pt
      $result.state = Read-WindowState $hwnd
    }
    'double-click' {
      $fg = Ensure-Foreground $hwnd
      $pt = Css-To-Screen $hwnd ([double]$req.x) ([double]$req.y) ([double]$req.innerWidth) ([double]$req.innerHeight)
      $mouseDown = $false
      try {
        Send-MouseMove $pt.x $pt.y
        Start-Sleep -Milliseconds 40
        Send-MouseDown; $mouseDown = $true; Start-Sleep -Milliseconds 30; Send-MouseUp; $mouseDown = $false
        Start-Sleep -Milliseconds 60
        Send-MouseDown; $mouseDown = $true; Start-Sleep -Milliseconds 30; Send-MouseUp; $mouseDown = $false
      } finally {
        if ($mouseDown) { try { Send-MouseUp } catch { } }
      }
      Start-Sleep -Milliseconds 200
      $result.foreground = $fg
      $result.point = $pt
      $result.state = Read-WindowState $hwnd
    }
    'drag' {
      $fg = Ensure-Foreground $hwnd
      $from = Css-To-Screen $hwnd ([double]$req.fromX) ([double]$req.fromY) ([double]$req.innerWidth) ([double]$req.innerHeight)
      $to = Css-To-Screen $hwnd ([double]$req.toX) ([double]$req.toY) ([double]$req.innerWidth) ([double]$req.innerHeight)
      $mouseDown = $false
      try {
        Send-MouseMove $from.x $from.y
        Start-Sleep -Milliseconds 60
        Send-MouseDown
        $mouseDown = $true
        Start-Sleep -Milliseconds 80
        $steps = 20
        for ($i = 1; $i -le $steps; $i++) {
          $nx = [int][Math]::Round($from.x + (($to.x - $from.x) * $i / $steps))
          $ny = [int][Math]::Round($from.y + (($to.y - $from.y) * $i / $steps))
          Send-MouseMove $nx $ny
          Start-Sleep -Milliseconds 16
        }
        Start-Sleep -Milliseconds 60
      } finally {
        if ($mouseDown) {
          try { Send-MouseUp } catch { }
        }
      }
      Start-Sleep -Milliseconds 150
      $result.foreground = $fg
      $result.from = $from
      $result.to = $to
      $result.state = Read-WindowState $hwnd
    }
    'key-chord' {
      $fg = Ensure-Foreground $hwnd
      $keys = @($req.keys)
      Send-Chord $keys
      Start-Sleep -Milliseconds 150
      $result.foreground = $fg
      $result.keys = $keys
      $result.state = Read-WindowState $hwnd
    }
    default {
      throw "unknown action: $action"
    }
  }

  $result | ConvertTo-Json -Compress -Depth 8
} catch {
  @{ ok = $false; error = $_.Exception.Message; action = [string]$req.action } | ConvertTo-Json -Compress -Depth 6
  exit 1
}
