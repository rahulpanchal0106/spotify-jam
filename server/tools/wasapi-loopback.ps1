<#
.SYNOPSIS
  Streams whatever the host's default playback device is playing to stdout, as
  raw 16-bit stereo PCM, for ffmpeg to encode.

.DESCRIPTION
  ffmpeg's DirectShow input cannot capture WASAPI loopback, and Stereo Mix is
  not exposed to DirectShow either. The VB-CABLE route works but needs the
  Windows "Listen to this device" checkbox, which fails silently. This helper
  grabs the audio engine's own loopback mix instead, so Spotify keeps playing
  normally on the host's speakers while the guest receives the same audio.

  Contract with server/src/stream.ts:
    stderr : first line is "FORMAT sr=<rate> ch=<n> bits=<bits>"
    stdout : endless s16le stereo PCM at that sample rate, 4 bytes per frame

  Silence is written as real zero samples rather than nothing, so the encoder
  and the phone keep a continuous stream while nothing is playing.
#>

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class WasapiLoopback
{
    const int eRender = 0;
    const int eConsole = 0;
    const int CLSCTX_ALL = 23;
    const int SHARED = 0;
    const uint LOOPBACK = 0x00020000;
    const int FLAG_SILENT = 0x2;

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    class MMDeviceEnumeratorComObject { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr collection);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IMMDevice
    {
        int Activate(ref Guid iid, int clsCtx, IntPtr activationParams,
                     [MarshalAs(UnmanagedType.IUnknown)] out object iface);
        int OpenPropertyStore(int access, out IntPtr store);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetState(out int state);
    }

    // Vtable order matters: these are raw COM vtables, not typed calls.
    [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient
    {
        int Initialize(int shareMode, uint streamFlags, long bufferDuration, long periodicity,
                       IntPtr format, ref Guid sessionGuid);
        int GetBufferSize(out uint frames);
        int GetStreamLatency(out long latency);
        int GetCurrentPadding(out uint padding);
        int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
        int GetMixFormat(out IntPtr format);
        int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        int Start();
        int Stop();
        int Reset();
        int SetEventHandle(IntPtr handle);
        int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient
    {
        int GetBuffer(out IntPtr data, out uint frames, out uint flags,
                      out ulong devicePosition, out ulong qpcPosition);
        int ReleaseBuffer(uint frames);
        int GetNextPacketSize(out uint packetLength);
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    static byte[] scratch;

    static void Check(int hr, string what)
    {
        if (hr < 0) throw new COMException("WASAPI: " + what + " failed", hr);
    }

    static short ReadSample(byte[] buffer, int offset, bool isFloat)
    {
        if (!isFloat) return BitConverter.ToInt16(buffer, offset);
        float value = BitConverter.ToSingle(buffer, offset);
        if (value > 1f) value = 1f;
        else if (value < -1f) value = -1f;
        return (short)Math.Round(value * 32767f);
    }

    // The audio engine hands out its own mix format (usually float32). The phone
    // only needs plain stereo s16, so this flattens to the first two channels.
    static void Convert(IntPtr data, int frames, int channels, bool isFloat, byte[] destination)
    {
        int bytesPerSample = isFloat ? 4 : 2;
        int sourceLength = frames * channels * bytesPerSample;
        if (scratch == null || scratch.Length < sourceLength)
        {
            scratch = new byte[Math.Max(sourceLength, 16384)];
        }
        Marshal.Copy(data, scratch, 0, sourceLength);

        int outIndex = 0;
        for (int frame = 0; frame < frames; frame++)
        {
            int baseIndex = frame * channels * bytesPerSample;
            short left = ReadSample(scratch, baseIndex, isFloat);
            short right = channels > 1
                ? ReadSample(scratch, baseIndex + bytesPerSample, isFloat)
                : left;
            destination[outIndex++] = (byte)(left & 0xFF);
            destination[outIndex++] = (byte)((left >> 8) & 0xFF);
            destination[outIndex++] = (byte)(right & 0xFF);
            destination[outIndex++] = (byte)((right >> 8) & 0xFF);
        }
    }

    public static int Run()
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
        IMMDevice device;
        Check(enumerator.GetDefaultAudioEndpoint(eRender, eConsole, out device),
              "there is no default playback device");

        object clientObject;
        Guid clientId = typeof(IAudioClient).GUID;
        Check(device.Activate(ref clientId, CLSCTX_ALL, IntPtr.Zero, out clientObject), "Activate");
        var client = (IAudioClient)clientObject;

        IntPtr formatPointer;
        Check(client.GetMixFormat(out formatPointer), "GetMixFormat");
        var format = (WAVEFORMATEX)Marshal.PtrToStructure(formatPointer, typeof(WAVEFORMATEX));

        bool isFloat = format.wFormatTag == 3;
        if (format.wFormatTag == 0xFFFE)
        {
            // WAVEFORMATEXTENSIBLE: SubFormat starts 24 bytes in, and its first
            // four bytes are the sample type (3 = IEEE float, 1 = PCM).
            var subFormatHead = new byte[4];
            Marshal.Copy(new IntPtr(formatPointer.ToInt64() + 24), subFormatHead, 0, 4);
            isFloat = subFormatHead[0] == 0x03;
        }

        bool supported = (isFloat && format.wBitsPerSample == 32)
                      || (!isFloat && format.wBitsPerSample == 16);
        if (!supported)
        {
            Console.Error.WriteLine("UNSUPPORTED tag=" + format.wFormatTag +
                                    " bits=" + format.wBitsPerSample);
            return 2;
        }

        Guid session = Guid.Empty;
        Check(client.Initialize(SHARED, LOOPBACK, 0, 0, formatPointer, ref session),
              "Initialize(loopback)");

        object captureObject;
        Guid captureId = typeof(IAudioCaptureClient).GUID;
        Check(client.GetService(ref captureId, out captureObject), "GetService");
        var capture = (IAudioCaptureClient)captureObject;

        int channels = format.nChannels;
        Console.Error.WriteLine("FORMAT sr=" + format.nSamplesPerSec +
                                " ch=" + channels +
                                " bits=" + format.wBitsPerSample);
        Console.Error.Flush();

        Check(client.Start(), "Start");

        var stdout = Console.OpenStandardOutput();
        byte[] pcm = null;

        // Loopback delivers nothing at all while the endpoint is idle, which
        // would leave ffmpeg with no input and the phone with a dead stream.
        // Emitting 10 ms of silence per idle tick keeps the timeline running.
        int silenceBytes = (int)(format.nSamplesPerSec / 100) * 4;
        var silence = new byte[silenceBytes];
        var clock = System.Diagnostics.Stopwatch.StartNew();
        long lastWrite = 0;

        while (true)
        {
            uint packet;
            Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
            if (packet == 0)
            {
                if (clock.ElapsedMilliseconds - lastWrite >= 10)
                {
                    stdout.Write(silence, 0, silenceBytes);
                    stdout.Flush();
                    lastWrite = clock.ElapsedMilliseconds;
                }
                Thread.Sleep(5);
                continue;
            }

            while (packet > 0)
            {
                IntPtr data;
                uint frames;
                uint flags;
                ulong devicePosition;
                ulong qpcPosition;
                Check(capture.GetBuffer(out data, out frames, out flags,
                                        out devicePosition, out qpcPosition), "GetBuffer");

                int outputLength = (int)frames * 4; // stereo s16
                if (pcm == null || pcm.Length < outputLength)
                {
                    pcm = new byte[Math.Max(outputLength, 16384)];
                }

                if ((flags & FLAG_SILENT) != 0 || data == IntPtr.Zero)
                {
                    Array.Clear(pcm, 0, outputLength);
                }
                else
                {
                    Convert(data, (int)frames, channels, isFloat, pcm);
                }

                capture.ReleaseBuffer(frames);
                stdout.Write(pcm, 0, outputLength);
                lastWrite = clock.ElapsedMilliseconds;

                Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
            }

            stdout.Flush();
        }
    }
}
'@

exit [WasapiLoopback]::Run()
