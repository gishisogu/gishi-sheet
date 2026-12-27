// 期待値ボードのパソコン側。画面のファイルを配り、JRA-VAN(JV-Link)と予想ページからデータを取ってくる。
// Windows に最初から入っている PowerShell 5.1 と .NET Framework だけで動くよう、C# 5 の範囲で書く。
// データの中身は読まずにそのまま渡す。解析と計算はすべて画面側(public/)で行う。

using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace KeibaEv
{
    /// <summary>利用者に理由を伝える失敗。</summary>
    public sealed class Problem : Exception
    {
        public readonly int Status;
        public readonly string Code;
        public bool Setup;       // JV-Link の設定画面で直せる
        public bool TryOther;    // もう一方(32bit / 64bit)の JV-Link なら使えるかもしれない
        public bool Temporary;   // 少し待てば直るかもしれない

        public Problem(int status, string code, string message) : base(message)
        {
            Status = status;
            Code = code;
        }

        public string ToJson()
        {
            return "{\"error\":" + Text.Json(Message) + ",\"code\":" + Text.Json(Code) + ",\"setup\":" + (Setup ? "true" : "false") + "}";
        }
    }

    public static class Text
    {
        public static string Json(string s)
        {
            var o = new StringBuilder("\"");
            foreach (char c in s ?? "")
            {
                if (c == '"' || c == '\\') o.Append('\\').Append(c);
                else if (c < ' ' || c == '<' || c == '\u2028' || c == '\u2029') o.Append("\\u").Append(((int)c).ToString("x4"));
                else o.Append(c);
            }
            return o.Append('"').ToString();
        }
    }

    /// <summary>
    /// JV-Link を呼ぶ側。別のプロセスで動かし、標準入出力で 1 行ずつやりとりする。
    /// JV-Link には 32bit 版と 64bit 版があり、返事が来なくなることもあるので、本体とは分けてある。
    /// </summary>
    public static class JvWorker
    {
        private const int NotRegistered = unchecked((int)0x80040154);
        private const int MaxRecord = 110000;
        private static Type type;
        private static object link;

        public static void Run()
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                string answer;
                try
                {
                    answer = Handle(line.Split(' '));
                }
                catch (Exception e)
                {
                    Exception real = e.InnerException ?? e;
                    link = null;
                    answer = "EXC " + Convert.ToBase64String(Encoding.UTF8.GetBytes(real.GetType().Name + ": " + real.Message));
                }
                Console.Out.WriteLine(answer);
                Console.Out.Flush();
            }
        }

        private static string Handle(string[] request)
        {
            if (link == null)
            {
                type = Type.GetTypeFromProgID("JVDTLab.JVLink");
                if (type == null) return "ERR Create 0";
                try
                {
                    link = Activator.CreateInstance(type);
                }
                catch (COMException e)
                {
                    if (e.ErrorCode != NotRegistered) throw;
                    return "ERR Create 0";
                }
                int started = Call("JVInit", "UNKNOWN");
                if (started != 0 && request[0] != "SETUP")
                {
                    link = null;
                    return "ERR JVInit " + started;
                }
            }
            if (request[0] == "SETUP") return "ERR JVSetUIProperties " + Call("JVSetUIProperties");
            return request[0] == "RACE" ? FetchStored(request[0], request[1], request[2]) : Fetch(request[0], request[1], request[2]);
        }

        /// <summary>速報データ(出馬表・オッズ・時系列オッズ)を読む。</summary>
        private static string Fetch(string spec, string key, string method)
        {
            int opened = Call("JVRTOpen", spec, key);
            if (opened == -202)
            {
                Call("JVClose");
                opened = Call("JVRTOpen", spec, key);
            }
            if (opened != 0)
            {
                Call("JVClose");
                return "ERR JVRTOpen " + opened;
            }
            var data = new MemoryStream();
            var files = new HashSet<string>();
            int read = ReadAll(method, null, data, files);
            Call("JVClose");
            // 手元に残った速報ファイルを消し、次も必ずサーバーから最新を取らせる
            foreach (string file in files) Call("JVFiledelete", file);
            if (read < 0) return "ERR JVRead " + read;
            return "OK " + Convert.ToBase64String(data.ToArray());
        }

        // 過去のデータのうち使う種別: レース・馬・払戻と、3連単(O6)を除く確定オッズ
        private static readonly HashSet<string> Wanted = new HashSet<string> { "RA", "SE", "HR", "O1", "O2", "O3", "O4", "O5" };

        /// <summary>確定した成績とオッズを、出た時期(開始-終了)を決めて読む。JV-Link が手元に残すファイルは、ほかのソフトも使うので消さない。</summary>
        private static string FetchStored(string spec, string period, string method)
        {
            int files;
            int opened = Open(spec, period, out files);
            if (opened == -202)
            {
                Call("JVClose");
                opened = Open(spec, period, out files);
            }
            if (opened != 0)
            {
                Call("JVClose");
                return "ERR JVOpen " + opened;
            }
            int done = 0; // 全部ダウンロードし終わるまで、読み始めてはいけない決まり
            while (files > 0 && (done = Call("JVStatus")) >= 0 && done < files) Thread.Sleep(200);
            if (done < 0)
            {
                Call("JVClose");
                return "ERR JVStatus " + done;
            }
            var data = new MemoryStream();
            var broken = new HashSet<string>();
            int read = ReadAll(method, Wanted, data, broken);
            Call("JVClose");
            if (read < 0)
            {
                foreach (string file in broken) Call("JVFiledelete", file); // 壊れたファイルは消し、次に取り直させる
                return "ERR JVRead " + read;
            }
            return "OK " + Convert.ToBase64String(data.ToArray());
        }

        private static int Open(string spec, string period, out int files)
        {
            object[] args = { spec, period, 1, 0, 0, "" };
            var byRef = new ParameterModifier(6);
            byRef[3] = byRef[4] = byRef[5] = true;
            int opened = Convert.ToInt32(type.InvokeMember("JVOpen", BindingFlags.InvokeMethod, null, link, args, new[] { byRef }, CultureInfo.InvariantCulture, null));
            files = Convert.ToInt32(args[4]);
            return opened;
        }

        /// <summary>
        /// 開いたデータを最後まで読み、0 か、失敗の番号(負)を返す。wanted があれば、ほかの種別のファイルは読み飛ばす。
        /// files には読んだファイルの名前を入れる。wanted があるときは、失敗したファイルの名前だけ。
        /// </summary>
        private static int ReadAll(string method, HashSet<string> wanted, MemoryStream data, HashSet<string> files)
        {
            int waits = 0;
            while (true)
            {
                byte[] record;
                string file;
                int read = Read(method, out record, out file);
                if (file.Length > 0 && (wanted == null || read < -3)) files.Add(file);
                if (read == 0) return 0;           // すべて読み終えた
                if (read == -1) continue;          // 次のファイルへ
                if (read == -3 && waits++ < 100)   // ダウンロード中
                {
                    Thread.Sleep(200);
                    continue;
                }
                if (read < 0) return read;
                if (wanted != null && !wanted.Contains(Encoding.ASCII.GetString(record, 0, 2)))
                {
                    Call("JVSkip"); // 1 つのファイルには 1 種別しか入っていない
                    continue;
                }
                int length = 0; // 1 件は改行で終わる。その後ろに前の残りがあっても使わない
                while (length < record.Length && record[length] != 0 && record[length] != 10 && record[length] != 13) length++;
                data.Write(record, 0, length);
                data.WriteByte(13);
                data.WriteByte(10);
            }
        }

        /// <summary>
        /// JVRead の文字列を、元の Shift_JIS のバイト列に戻す。ふつうは文字に直されて届くが、
        /// 直されないまま、1 バイトを 1 文字、または 2 バイトを 1 文字に詰めて届いても読めるようにする。
        /// </summary>
        public static byte[] ToBytes(string text)
        {
            if (text.Length > 0 && text[0] > 0x7f) return Encoding.Unicode.GetBytes(text); // レコードは必ず半角の英字で始まる
            bool raw = text.All(c => c <= 0xff) && text.Any(c => c > 0x7f);
            return Encoding.GetEncoding(raw ? 28591 : 932).GetBytes(text);
        }

        private static int Call(string name, params object[] args)
        {
            return Convert.ToInt32(type.InvokeMember(name, BindingFlags.InvokeMethod, null, link, args, CultureInfo.InvariantCulture));
        }

        /// <summary>
        /// 1 件読む。JVGets(公式サンプルの読み方)は Shift_JIS のまま、JVRead は文字に直して返してくる。
        /// どちらも、受け取る場所と長さをこちらから渡す決まり。渡さないと JV-Link の中で落ちることがある。
        /// </summary>
        private static int Read(string method, out byte[] record, out string file)
        {
            bool gets = method == "JVGets";
            object[] args = { gets ? (object)new VariantWrapper(new byte[1]) : new string('\0', MaxRecord), MaxRecord, "" };
            var byRef = new ParameterModifier(3);
            byRef[0] = byRef[2] = true;
            byRef[1] = !gets;
            int read = Convert.ToInt32(type.InvokeMember(method, BindingFlags.InvokeMethod, null, link, args, new[] { byRef }, CultureInfo.InvariantCulture, null));
            file = args[2] as string ?? "";
            record = gets ? args[0] as byte[] : ToBytes(args[0] as string ?? "");
            if (read > 0 && (record == null || record.Length < 2)) throw new InvalidDataException(method + " returned no data");
            return read;
        }
    }

    /// <summary>JvWorker を起動し、順番に 1 件ずつ頼む。</summary>
    public sealed class JvLink
    {
        private const int AnswerSeconds = 40;

        private sealed class Kept
        {
            public byte[] Body;
            public Problem Problem;
            public DateTime Until;
        }

        private readonly string[] shells;
        private readonly string script;
        private readonly object turn = new object();
        private readonly Dictionary<string, Kept> kept = new Dictionary<string, Kept>();
        private readonly Worker[] workers;
        private int current;
        private string method = "JVGets"; // データの読み方。これで落ちるパソコンでは JVRead に替える

        public JvLink(string[] shells, string script)
        {
            this.shells = shells;
            this.script = script;
            workers = new Worker[shells.Length];
        }

        /// <summary>データを取る。同じ内容は seconds 秒のあいだ取り直さない。返事は patience 秒まで待つ。</summary>
        public byte[] Get(string spec, string key, int seconds, int patience = AnswerSeconds)
        {
            lock (turn)
            {
                DateTime now = DateTime.UtcNow;
                foreach (string old in kept.Where(x => x.Value.Until <= now).Select(x => x.Key).ToList()) kept.Remove(old);
                Kept entry;
                string id = spec + " " + key;
                if (!kept.TryGetValue(id, out entry))
                {
                    entry = new Kept();
                    try
                    {
                        entry.Body = Load(id, patience);
                    }
                    catch (Problem problem)
                    {
                        entry.Problem = problem;
                        seconds = 5;
                    }
                    entry.Until = DateTime.UtcNow.AddSeconds(seconds);
                    kept[id] = entry;
                }
                if (entry.Problem != null) throw entry.Problem;
                return entry.Body;
            }
        }

        /// <summary>JV-Link の設定画面を開く。閉じられるまで待たない。</summary>
        public void OpenSetup()
        {
            int first = current;
            var thread = new Thread(() =>
            {
                for (int i = 0; i < shells.Length; i++)
                {
                    var worker = new Worker(shells[(first + i) % shells.Length], script);
                    string answer = worker.Ask("SETUP", 1800);
                    worker.Stop();
                    if (answer == null || !answer.StartsWith("ERR Create ")) break;
                }
                lock (turn) kept.Clear(); // 直した設定ですぐ試せるように
            });
            thread.IsBackground = true;
            thread.Start();
        }

        private byte[] Load(string request, int patience)
        {
            Problem reason = null;
            int first = current;
            for (int i = 0; i < shells.Length; i++)
            {
                int index = (first + i) % shells.Length;
                try
                {
                    byte[] body = AskWithRetry(index, request, patience);
                    current = index;
                    return body;
                }
                catch (Problem problem)
                {
                    if (!problem.TryOther)
                    {
                        current = index;
                        throw;
                    }
                    // 「入っていない」より「利用キーが無い」のほうが役に立つ理由
                    if (reason != null && (reason.Code != "missing" || problem.Code == "missing")) continue;
                    reason = problem;
                    current = index;
                }
            }
            throw reason;
        }

        private byte[] AskWithRetry(int index, string request, int patience)
        {
            Stopwatch clock = Stopwatch.StartNew();
            bool changed = false;
            for (int attempt = 0; ; attempt++)
            {
                if (workers[index] != null && workers[index].Heavy)
                {
                    workers[index].Stop();
                    workers[index] = null;
                }
                if (workers[index] == null) workers[index] = new Worker(shells[index], script);
                string answer = workers[index].Ask(request + " " + method, patience);
                if (answer != null && answer.StartsWith("OK ")) return Convert.FromBase64String(answer.Substring(3));
                bool crashed = answer == null ? workers[index].Exited : answer.StartsWith("EXC ");
                Problem problem = answer == null ? NoAnswer(workers[index]) : Explain(answer);
                if (answer == null || crashed || problem.TryOther || attempt == 1)
                {
                    workers[index].Stop();
                    workers[index] = null;
                }
                if (crashed && !changed)
                {
                    changed = true;
                    method = method == "JVGets" ? "JVRead" : "JVGets";
                    continue;
                }
                if (!problem.Temporary || attempt >= 2 || clock.Elapsed.TotalSeconds > 20) throw problem;
                Thread.Sleep(1000 * (attempt + 1));
            }
        }

        private static Problem NoAnswer(Worker worker)
        {
            string last = worker.LastError;
            return worker.Exited
                ? new Problem(502, "stopped", "JV-Link を呼び出すプログラムが止まりました。" + (last.Length > 0 ? "(" + last + ")" : ""))
                : new Problem(504, "timeout", "JV-Link から返事がありません。パソコンに JRA-VAN の画面(お知らせや設定)が開いていないか確かめてください。");
        }

        private static Problem Missing()
        {
            return new Problem(503, "missing", "このパソコンに JV-Link が入っていません。オッズの取得には、JRA-VAN Data Lab.(データラボ)の JV-Link と利用キーが必要です。") { TryOther = true };
        }

        private static Problem Explain(string answer)
        {
            string[] parts = answer.Split(' ');
            if (parts[0] == "EXC")
            {
                return new Problem(502, "exception", "JV-Link を呼び出せませんでした。(" + Encoding.UTF8.GetString(Convert.FromBase64String(parts[1])) + ")") { TryOther = true };
            }
            if (parts[1] == "Create") return Missing();
            int code = int.Parse(parts[2], CultureInfo.InvariantCulture);
            string where = "(" + parts[1] + " " + code + ")";
            // 常駐サービスが落ちると、利用キーや設定に問題が無くても -303 や -211 が返ってくる
            string agent = code == -303 || code == -211 ? StoppedAgent() : null;
            if (agent != null) return new Problem(502, "agent", "JV-Link の常駐サービス(" + agent + ")が止まっています。パソコンを再起動してください。" + where) { TryOther = true };
            switch (code)
            {
                case -1:
                    return new Problem(404, "-1", "JRA-VAN にまだデータがありません。");
                case -112: // 期間の終わりを決めて取る呼び方を、古い JV-Link は知らない
                case -113:
                    return new Problem(502, parts[2], "JV-Link が古いようです。新しい JV-Link を入れてください。" + where);
                case -211:
                    return new Problem(502, "-211", "JV-Link の設定に問題があります。設定を開き、保存先のフォルダーを確かめて OK を押してください。直らなければ JV-Link を入れ直してください。" + where) { Setup = true, TryOther = true };
                case -301:
                    return new Problem(502, "-301", "JRA-VAN の利用キーが認証されません。キーが正しいか、ほかのパソコンで使っていないか確かめてください。" + where) { Setup = true, TryOther = true };
                case -302:
                    return new Problem(502, "-302", "JRA-VAN の利用キーの有効期限が切れています。" + where) { Setup = true, TryOther = true };
                case -303:
                    return new Problem(502, "-303", "JV-Link に JRA-VAN の利用キーが設定されていません。" + where) { Setup = true, TryOther = true };
                case -305:
                    return new Problem(502, "-305", "JRA-VAN の利用規約にまだ同意していません。" + where) { Setup = true, TryOther = true };
                case -504:
                    return new Problem(502, "-504", "JRA-VAN がメンテナンス中です。" + where);
                case -402:
                case -403:
                case -503:
                    return new Problem(502, parts[2], "JV-Link が受け取ったデータを読めませんでした。続くときは、TARGET などほかの JRA-VAN ソフトを閉じてみてください。" + where) { Temporary = true };
                case -411:
                case -412:
                case -413:
                case -421:
                case -431:
                case -502:
                    return new Problem(502, parts[2], "JRA-VAN との通信に失敗しました。続くときは、パソコンの IPv6 をオフにするか、セキュリティソフトが通信を止めていないか確かめてください。" + where) { Temporary = true };
                default:
                    return new Problem(502, parts[2], "JV-Link がエラーを返しました。" + where);
            }
        }

        /// <summary>自動で動いているはずの JV-Link の常駐サービスが落ちていれば、その名前。</summary>
        private static string StoppedAgent()
        {
            try
            {
                using (RegistryKey services = Registry.LocalMachine.OpenSubKey("SYSTEM\\CurrentControlSet\\Services"))
                {
                    foreach (string name in services.GetSubKeyNames().Where(x => x.StartsWith("JVLink", StringComparison.OrdinalIgnoreCase)))
                    {
                        using (RegistryKey service = services.OpenSubKey(name))
                        {
                            Match program = Regex.Match(service.GetValue("ImagePath") as string ?? "", "([^\\\\\"]+)\\.exe", RegexOptions.IgnoreCase);
                            bool automatic = Convert.ToInt32(service.GetValue("Start") ?? 0) == 2;
                            if (automatic && program.Success && Process.GetProcessesByName(program.Groups[1].Value).Length == 0) return name;
                        }
                    }
                }
            }
            catch (Exception) { } // 調べられなければ、返ってきた番号どおりの説明をする
            return null;
        }

        /// <summary>JvWorker のプロセス 1 つ。</summary>
        private sealed class Worker
        {
            private readonly Process process;
            private readonly Queue<string> errors = new Queue<string>();

            public Worker(string shell, string script)
            {
                process = new Process();
                process.StartInfo = new ProcessStartInfo(shell, "-NoProfile -ExecutionPolicy Bypass -STA -File \"" + script + "\" -JvLink")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                process.ErrorDataReceived += (sender, e) =>
                {
                    if (string.IsNullOrWhiteSpace(e.Data)) return;
                    lock (errors)
                    {
                        errors.Enqueue(e.Data.Trim());
                        if (errors.Count > 4) errors.Dequeue();
                    }
                };
                process.Start();
                process.BeginErrorReadLine();
            }

            /// <summary>一日じゅう動かしてメモリを使いすぎたか。そうなったら新しいプロセスに替える。</summary>
            public bool Heavy
            {
                get
                {
                    process.Refresh();
                    return !process.HasExited && process.PrivateMemorySize64 > 700L * 1024 * 1024;
                }
            }

            public bool Exited
            {
                get { return process.WaitForExit(500); }
            }

            public string LastError
            {
                get { lock (errors) return string.Join(" ", errors); }
            }

            /// <summary>1 行頼んで 1 行受け取る。返事が無ければ null。</summary>
            public string Ask(string request, int seconds)
            {
                DateTime limit = DateTime.UtcNow.AddSeconds(seconds);
                try
                {
                    process.StandardInput.WriteLine(request);
                    process.StandardInput.Flush();
                    while (true)
                    {
                        var line = process.StandardOutput.ReadLineAsync();
                        double left = (limit - DateTime.UtcNow).TotalMilliseconds;
                        if (!line.Wait((int)Math.Max(1, left)) || line.Result == null) return null;
                        if (Regex.IsMatch(line.Result, "^(OK|ERR|EXC) ")) return line.Result;
                    }
                }
                catch (IOException)
                {
                    return null; // もう終わっている
                }
                catch (AggregateException)
                {
                    return null;
                }
            }

            public void Stop()
            {
                try
                {
                    if (!process.HasExited) process.Kill();
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
                process.Dispose();
            }
        }
    }

    /// <summary>過去のデータと、検証の結果の置き場。一度取った過去のデータは、次から JRA-VAN に取りに行かない。</summary>
    public sealed class Shelf
    {
        private readonly object turn = new object(); // 書いている途中のものを読まない
        private readonly string folder;

        public Shelf()
        {
            string home = Environment.GetEnvironmentVariable("LOCALAPPDATA");
            folder = Path.Combine(string.IsNullOrEmpty(home) ? Path.GetTempPath() : home, "keiba-ev", "past");
        }

        /// <summary>置いてあればそれを、無ければ load で取って置いてから返す。</summary>
        public byte[] Get(string name, Func<byte[]> load)
        {
            byte[] body = Find(name);
            if (body == null)
            {
                body = load();
                Put(name, body);
            }
            return body;
        }

        /// <summary>置いてある中身。無いか、壊れて読めなければ null。</summary>
        public byte[] Find(string name)
        {
            try
            {
                string path = Path.Combine(folder, name + ".gz");
                lock (turn)
                {
                    if (!File.Exists(path)) return null;
                    using (var zip = new GZipStream(File.OpenRead(path), CompressionMode.Decompress))
                    {
                        var all = new MemoryStream();
                        zip.CopyTo(all);
                        return all.Length > 0 ? all.ToArray() : null;
                    }
                }
            }
            catch (IOException) { }
            catch (InvalidDataException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        /// <summary>置く。書けなくても、今回の分は使えるので続ける。</summary>
        public void Put(string name, byte[] body)
        {
            string path = Path.Combine(folder, name + ".gz");
            string part = path + ".part"; // 途中で切れても、読めないファイルを残さない
            try
            {
                lock (turn)
                {
                    Directory.CreateDirectory(folder);
                    using (var zip = new GZipStream(File.Create(part), CompressionMode.Compress)) zip.Write(body, 0, body.Length);
                    File.Delete(path);
                    File.Move(part, path);
                }
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    /// <summary>予想ページを取ってくる。決まったサイトの https だけ。</summary>
    public static class PredictionPage
    {
        private const string Site = "aikeiba-blog.com";
        private const int MaxBytes = 8 * 1024 * 1024;

        public static byte[] Load(string address, out string charset)
        {
            Uri url;
            if (!Uri.TryCreate(address, UriKind.Absolute, out url)) throw new Problem(400, "url", "URL の形が正しくありません。");
            for (int hop = 0; hop < 4; hop++)
            {
                if (url.Scheme != "https" || !url.IsDefaultPort || !(url.Host == Site || url.Host.EndsWith("." + Site, StringComparison.Ordinal)))
                {
                    throw new Problem(403, "site", "URL から読めるのは " + Site + " のページだけです。ほかのサイトは、ページの表をコピーして貼り付けてください。");
                }
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.UserAgent = "keiba-ev/1.0 (personal use)";
                request.AllowAutoRedirect = false;
                request.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
                request.Timeout = request.ReadWriteTimeout = 20000;
                try
                {
                    using (var response = (HttpWebResponse)request.GetResponse())
                    {
                        string next = response.Headers["Location"];
                        if ((int)response.StatusCode >= 300 && next != null)
                        {
                            url = new Uri(url, next);
                            continue;
                        }
                        Match m = Regex.Match(response.ContentType ?? "", "charset=[\"']?([\\w-]+)", RegexOptions.IgnoreCase);
                        charset = m.Groups[1].Value;
                        return ReadAll(response.GetResponseStream());
                    }
                }
                catch (WebException e)
                {
                    var response = e.Response as HttpWebResponse;
                    if (response != null)
                    {
                        using (response) throw new Problem(502, "page", "予想ページを開けません。(HTTP " + (int)response.StatusCode + ")");
                    }
                    throw new Problem(502, "page", url.Host + " に接続できません。(" + e.Status + ")");
                }
            }
            throw new Problem(502, "page", "予想ページの転送が多すぎます。");
        }

        private static byte[] ReadAll(Stream stream)
        {
            var all = new MemoryStream();
            var buffer = new byte[16384];
            int n;
            while ((n = stream.Read(buffer, 0, buffer.Length)) > 0)
            {
                all.Write(buffer, 0, n);
                if (all.Length > MaxBytes) throw new Problem(502, "page", "予想ページが大きすぎます。");
            }
            return all.ToArray();
        }
    }

    /// <summary>画面とデータを配る小さな Web サーバー。</summary>
    public sealed class WebServer
    {
        private const string Policy = "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        private static readonly Dictionary<string, string> Types = new Dictionary<string, string>
        {
            { ".html", "text/html; charset=utf-8" },
            { ".js", "text/javascript; charset=utf-8" },
            { ".css", "text/css; charset=utf-8" },
            { ".svg", "image/svg+xml" },
            { ".png", "image/png" },
            { ".webmanifest", "application/manifest+json; charset=utf-8" },
        };

        private readonly string root;
        private readonly string version; // 入れ替えて入れた版の番号(update.ps1 が書く)。無ければ空
        private readonly JvLink link;
        private readonly Shelf shelf = new Shelf();
        private readonly TcpListener listener;
        public readonly int Port;

        public WebServer(string root, int port, JvLink link)
        {
            this.root = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            this.link = link;
            string about = Path.Combine(this.root, "..", "windows", "version.txt");
            version = File.Exists(about) ? File.ReadAllText(about).Split(' ')[0] : "";
            listener = new TcpListener(IPAddress.Any, port); // ExclusiveAddressUse は付けない。付けると、閉じてすぐ開き直したときに同じ番号を使えない
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
        }

        public void Serve()
        {
            while (true)
            {
                TcpClient client = listener.AcceptTcpClient();
                var thread = new Thread(() => Talk(client));
                thread.IsBackground = true;
                thread.Start();
            }
        }

        private void Talk(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 10000;
                    client.SendTimeout = 30000;
                    client.NoDelay = true;
                    NetworkStream stream = client.GetStream();
                    var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    string[] first = ReadHead(stream, headers);
                    if (first == null) return;
                    string host = HeaderOf(headers, "Host");
                    // 中継するソフトを通ると、外からの通信もこのパソコンから来たように見えるので、開いているアドレスでも確かめる
                    bool local = IPAddress.IsLoopback(((IPEndPoint)client.Client.RemoteEndPoint).Address) && Regex.IsMatch(host, @"^(localhost|127\.0\.0\.1)(:\d+)?$", RegexOptions.IgnoreCase);
                    Reply reply;
                    try
                    {
                        reply = Answer(first[0], first[1], headers, host, local, ReadBody(stream, headers));
                    }
                    catch (Problem problem)
                    {
                        reply = new Reply(problem.Status, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(problem.ToJson()));
                    }
                    catch (Exception e)
                    {
                        Console.WriteLine(e);
                        reply = new Reply(500, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(new Problem(500, "bug", "プログラムの中でエラーが起きました。(" + e.Message + ")").ToJson()));
                    }
                    Send(stream, reply, first[0] == "HEAD", !local && HeaderOf(headers, "Accept-Encoding").Contains("gzip"));
                }
                catch (IOException) { }      // 相手が途中で切った
                catch (SocketException) { }
            }
        }

        private sealed class Reply
        {
            public readonly int Status;
            public readonly string Type;
            public readonly byte[] Body;
            public string Charset;
            public bool Page;

            public Reply(int status, string type, byte[] body)
            {
                Status = status;
                Type = type;
                Body = body;
            }
        }

        private static string HeaderOf(Dictionary<string, string> headers, string name)
        {
            string value;
            return headers.TryGetValue(name, out value) ? value : "";
        }

        private static string[] ReadHead(Stream stream, Dictionary<string, string> headers)
        {
            var head = new MemoryStream();
            int tail = 0;
            while (tail != 0x0d0a0d0a)
            {
                int b = stream.ReadByte();
                if (b < 0 || head.Length > 16384) return null;
                if (b == 0x16 && head.Length == 0) return null; // https:// でつなごうとしている。すぐ閉じれば、ブラウザが待たずに http:// でやり直す
                head.WriteByte((byte)b);
                tail = (tail << 8) | b;
            }
            string[] lines = Encoding.ASCII.GetString(head.ToArray()).Split(new[] { "\r\n" }, StringSplitOptions.None);
            foreach (string line in lines.Skip(1))
            {
                int colon = line.IndexOf(':');
                if (colon > 0) headers[line.Substring(0, colon).Trim()] = line.Substring(colon + 1).Trim();
            }
            string[] first = lines[0].Split(' ');
            return first.Length == 3 && first[1].StartsWith("/", StringComparison.Ordinal) ? first : null;
        }

        /// <summary>送られてきた中身(無ければ空)。断る要求でも読み切る。読み残して閉じると、断る返事が相手に届かない。</summary>
        private static byte[] ReadBody(Stream stream, Dictionary<string, string> headers)
        {
            string length;
            int size = 0;
            if (headers.TryGetValue("Content-Length", out length) && (!int.TryParse(length, out size) || size < 0 || size > 8000000)) throw new Problem(400, "body", "送られてきた中身が大きすぎます。");
            var body = new byte[size];
            for (int at = 0, read; at < size; at += read)
            {
                read = stream.Read(body, at, size - at);
                if (read == 0) throw new IOException();
            }
            return body;
        }

        /// <summary>zip は圧縮してよい相手かどうか。オッズは 3 分の 1 になり、外で見るときの通信量が減る。</summary>
        private static void Send(Stream stream, Reply reply, bool headOnly, bool zip)
        {
            zip = zip && reply.Body.Length > 1000 && reply.Type != "image/png";
            byte[] body = zip ? Zip(reply.Body) : reply.Body;
            var head = new StringBuilder("HTTP/1.1 " + reply.Status + " " + (reply.Status < 300 ? "OK" : "Error") + "\r\n");
            head.Append("Content-Type: " + reply.Type + "\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n");
            if (zip) head.Append("Content-Encoding: gzip\r\n");
            head.Append("X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nCache-Control: " + (reply.Page ? "no-cache" : "no-store") + "\r\n");
            if (reply.Page) head.Append("Content-Security-Policy: " + Policy + "\r\n");
            if (reply.Charset != null) head.Append("X-Source-Charset: " + reply.Charset + "\r\n");
            byte[] bytes = Encoding.ASCII.GetBytes(head.Append("\r\n").ToString());
            stream.Write(bytes, 0, bytes.Length);
            if (!headOnly) stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static byte[] Zip(byte[] body)
        {
            var small = new MemoryStream();
            using (var zip = new GZipStream(small, CompressionMode.Compress)) zip.Write(body, 0, body.Length);
            return small.ToArray();
        }

        private Reply Answer(string method, string target, Dictionary<string, string> headers, string host, bool local, byte[] body)
        {
            // 名前を差し替えて家の中のサーバーを読もうとするページ(DNS リバインディング)を断る。
            // 点の無い名前(パソコンの名前)と Tailscale の .ts.net は、よそのページの作り手が用意できないので通す
            if (!Regex.IsMatch(host, @"^(\d+\.\d+\.\d+\.\d+|[a-z0-9-]+|[a-z0-9.-]+\.ts\.net)(:\d+)?$", RegexOptions.IgnoreCase)) throw new Problem(403, "host", "この名前では開けません。");
            int mark = target.IndexOf('?');
            string path = Uri.UnescapeDataString(mark < 0 ? target : target.Substring(0, mark));
            Dictionary<string, string> query = Query(mark < 0 ? "" : target.Substring(mark + 1));
            if (method == "POST" && (path == "/api/setup" || path == "/api/quit" || path == "/api/study" || path == "/api/form" || path == "/api/allow"))
            {
                string origin = HeaderOf(headers, "Origin");
                OnlyHere(local && (origin == "" || origin == "http://" + host));
                if (path == "/api/setup") link.OpenSetup();
                else if (path == "/api/quit") new Thread(Quit).Start();
                else if (path == "/api/allow") Allow();
                else if (body.Length > 0) shelf.Put(path.Substring(5), body);
                return Json("{}");
            }
            if (method != "GET" && method != "HEAD") throw new Problem(405, "method", "この操作はできません。");
            switch (path)
            {
                case "/api/status":
                    return Json("{\"app\":\"keiba-ev\",\"version\":" + Text.Json(version) + ",\"local\":" + (local ? "true" : "false") + ",\"lan\":" + Urls(Network.Nearby()) + ",\"away\":" + Urls(Network.Anywhere()) + "}");
                case "/api/day":
                    return Data(link.Get("0B15", Need(query, "date", @"^20\d{6}$"), 120));
                case "/api/odds":
                    return Data(link.Get("0B30", Need(query, "race", @"^20\d{10}$"), 10));
                case "/api/past": // 確定した成績と最終オッズ。from から to(どちらも日付)までに出たもの
                    OnlyHere(local);
                    string period = Need(query, "from", @"^20\d{6}$") + "000000-" + Need(query, "to", @"^20\d{6}$") + "000000";
                    return Data(shelf.Get("RACE_" + period, () => link.Get("RACE", period, 0, 120)));
                case "/api/trend": // 発走前のオッズの動き
                    OnlyHere(local);
                    string race = Need(query, "race", @"^20\d{10}$");
                    return Data(shelf.Get("0B41_" + race, () => link.Get("0B41", race, 0)));
                case "/api/study": // 過去のオッズで検証した結果。パソコンの画面が置き、iPhone からも読む
                case "/api/form": // 馬ごとの足し引きに使う、過去 1 年の成績の表。同じく
                    return Json(Encoding.UTF8.GetString(shelf.Find(path.Substring(5)) ?? new byte[] { 123, 125 }));
                case "/api/page":
                    string charset;
                    byte[] page = PredictionPage.Load(Need(query, "url", @"^.{1,2000}$"), out charset);
                    return new Reply(200, "text/plain; charset=x-user-defined", page) { Charset = charset };
            }
            return StaticFile(path);
        }

        private string Urls(IEnumerable<string> addresses)
        {
            return "[" + string.Join(",", addresses.Select(a => Text.Json("http://" + a + ":" + Port))) + "]";
        }

        /// <summary>Tailscale を通って来る通信を、Windows のファイアウォールに通させる。管理者の確認が出て、答えるまで待つ。</summary>
        private void Allow()
        {
            string card = NetworkInterface.GetAllNetworkInterfaces().Where(Network.IsTailscale).Select(x => x.Name).FirstOrDefault();
            if (card == null) throw new Problem(409, "tailscale", "このパソコンの Tailscale が動いていません。");
            string me = Process.GetCurrentProcess().MainModule.FileName;
            string script = Path.GetFullPath(Path.Combine(root, "..", "windows", "allow.ps1"));
            var start = new ProcessStartInfo(me, "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -Program \"" + me + "\" -Port " + Port + " -Interface \"" + card + "\"");
            start.UseShellExecute = true;
            start.Verb = "runas";
            start.WindowStyle = ProcessWindowStyle.Hidden;
            try
            {
                using (Process process = Process.Start(start))
                {
                    process.WaitForExit();
                    if (process.ExitCode != 0) throw new Problem(500, "allow", "許可を付けられませんでした。(" + process.ExitCode + ")");
                }
            }
            catch (System.ComponentModel.Win32Exception)
            {
                throw new Problem(409, "declined", "Windows の確認で「はい」が選ばれなかったので、何も変えていません。");
            }
        }

        /// <summary>新しい版と入れ替わるために終わる。返事を送り終えるまで少し待つ。</summary>
        private static void Quit()
        {
            Thread.Sleep(300);
            Environment.Exit(0);
        }

        private static void OnlyHere(bool local)
        {
            if (!local) throw new Problem(403, "local", "この操作は、このソフトを動かしているパソコンでだけできます。");
        }

        private static Reply Json(string body)
        {
            return new Reply(200, "application/json; charset=utf-8", Encoding.UTF8.GetBytes(body));
        }

        private static Reply Data(byte[] body)
        {
            return new Reply(200, "application/octet-stream", body);
        }

        private static string Need(Dictionary<string, string> query, string name, string pattern)
        {
            string value;
            if (!query.TryGetValue(name, out value) || !Regex.IsMatch(value, pattern)) throw new Problem(400, "query", name + " が正しくありません。");
            return value;
        }

        private static Dictionary<string, string> Query(string text)
        {
            var out_ = new Dictionary<string, string>();
            foreach (string pair in text.Split('&'))
            {
                int eq = pair.IndexOf('=');
                if (eq > 0) out_[pair.Substring(0, eq)] = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
            }
            return out_;
        }

        private Reply StaticFile(string path)
        {
            string type;
            string file = null;
            if (path.IndexOfAny(Path.GetInvalidPathChars()) < 0 && path.IndexOf(':') < 0) file = Path.GetFullPath(Path.Combine(root, path == "/" ? "index.html" : path.TrimStart('/')));
            if (file == null || !file.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !Types.TryGetValue(Path.GetExtension(file), out type) || !File.Exists(file))
            {
                throw new Problem(404, "file", "ページがありません。");
            }
            return new Reply(200, type, File.ReadAllBytes(file)) { Page = true };
        }
    }

    public static class Network
    {
        public static bool IsListening(int port)
        {
            return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(x => x.Port == port);
        }

        /// <summary>同じ Wi-Fi の端末から見えるアドレス。仮想の接続を外すため、出口のある接続だけにする。</summary>
        public static List<string> Nearby()
        {
            return Addresses(x => !IsTailscale(x) && x.OperationalStatus == OperationalStatus.Up && x.NetworkInterfaceType != NetworkInterfaceType.Loopback
                && x.GetIPProperties().GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any)));
        }

        /// <summary>家の外からも使えるアドレス。自分の端末どうしだけをつなぐ Tailscale が動いているときにだけある。</summary>
        public static List<string> Anywhere()
        {
            return Addresses(IsTailscale).Where(a => a.StartsWith("100.", StringComparison.Ordinal)).ToList();
        }

        public static bool IsTailscale(NetworkInterface card)
        {
            return (card.Name + card.Description).IndexOf("Tailscale", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static List<string> Addresses(Func<NetworkInterface, bool> wanted)
        {
            try
            {
                return NetworkInterface.GetAllNetworkInterfaces().Where(wanted).SelectMany(x => x.GetIPProperties().UnicastAddresses)
                    .Where(a => a.Address.AddressFamily == AddressFamily.InterNetwork).Select(a => a.Address.ToString()).ToList();
            }
            catch (NetworkInformationException)
            {
                return new List<string>();
            }
        }
    }

    public static class Program
    {
        [DllImport("kernel32.dll")]
        private static extern uint SetThreadExecutionState(uint state);

        public static void Run(string root, int port, string[] shells, string script, bool open)
        {
            try
            {
                ServicePointManager.SecurityProtocol |= (SecurityProtocolType)3072; // TLS 1.2
            }
            catch (NotSupportedException) { }
            WebServer server = null;
            Stopwatch clock = Stopwatch.StartNew();
            for (int p = port; server == null;)
            {
                try
                {
                    server = new WebServer(root, p, new JvLink(shells, script));
                }
                catch (SocketException)
                {
                    if (AlreadyRunning(p))
                    {
                        Console.WriteLine("期待値ボードはすでに動いています。");
                        if (open) Browse(p);
                        return;
                    }
                    // 成績の記録はブラウザが番号ごとに分けて持つので、番号はなるべく変えない。ほかのソフトが使っているときだけ次の番号にする
                    if (clock.Elapsed.TotalSeconds < 150 && !Network.IsListening(p)) Thread.Sleep(1000); // 閉じたばかりの通信が片付くのを待つ
                    else if (p++ >= port + 9) throw;
                }
            }
            string line = new string('-', 60);
            Console.WriteLine(line);
            Console.WriteLine(" 期待値ボードを起動しました。このウィンドウを閉じると終わります。");
            Console.WriteLine();
            Console.WriteLine("   このパソコン             http://127.0.0.1:" + server.Port);
            foreach (string address in Network.Anywhere()) Console.WriteLine("   iPhone(家でも外でも)     http://" + address + ":" + server.Port);
            foreach (string address in Network.Nearby()) Console.WriteLine("   iPhone(同じ Wi-Fi だけ)  http://" + address + ":" + server.Port);
            Console.WriteLine(line);
            KeepAwake();
            if (open) Browse(server.Port);
            server.Serve();
        }

        /// <summary>動かしている間、パソコンが自動でスリープしないようにする(画面は消えてよい)。</summary>
        private static void KeepAwake()
        {
            try
            {
                SetThreadExecutionState(0x80000001);
            }
            catch (Exception) { } // できなくても、ほかの動きには関係ない
        }

        private static bool AlreadyRunning(int port)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/status");
                request.Timeout = 3000;
                request.Proxy = null;
                using (WebResponse response = request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream())) return reader.ReadToEnd().Contains("\"keiba-ev\"");
            }
            catch (WebException)
            {
                return false;
            }
        }

        private static void Browse(int port)
        {
            try
            {
                Process.Start(new ProcessStartInfo("http://127.0.0.1:" + port + "/") { UseShellExecute = true });
            }
            catch (System.ComponentModel.Win32Exception)
            {
                Console.WriteLine(" ブラウザを開けませんでした。上のアドレスを自分で開いてください。");
            }
        }
    }
}
