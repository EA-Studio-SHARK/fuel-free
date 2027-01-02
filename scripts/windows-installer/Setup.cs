using System;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Reflection;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;
using System.Collections.Generic;
using System.Security.Cryptography;
[assembly: AssemblyTitle("FUEL Free 安装助手")]
[assembly: AssemblyProduct("FUEL Free")]
[assembly: AssemblyVersion("1.1.4.1")]
[assembly: AssemblyFileVersion("1.1.4.1")]

class Setup : Form {
    const string Package="dsh-fuel-1.1.4.tgz";
    const string Digest="acd7685a59943f40d5f9194057d5b7ce99fcd72b350a9e6fc73389e410a3e84d";
    static readonly Assembly App=typeof(Setup).Assembly;
    static readonly Color Ink=Color.FromArgb(23,24,29), Gray=Color.FromArgb(82,89,102), Blue=Color.FromArgb(45,84,220);
    readonly Button install, remove;
    readonly Label status;
    readonly ProgressBar bar;
    bool busy,waiting,cancelWait;
    CancellationTokenSource pendingQuit;
    readonly Button closeButton;
    readonly CheckBox openHost;
    readonly float scale;
    [STAThread] static void Main(){
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using(var guard=new Mutex(false,@"Local\AnyAll.Fuel.Setup")){
            try { if(!guard.WaitOne(0)){ MessageBox.Show("已有 FUEL 安装窗口，请返回原窗口。"); return; } }
            catch(AbandonedMutexException){}
            try { Application.Run(new Setup()); } finally { guard.ReleaseMutex(); }
        }
    }
    Label TextAt(string s,int x,int y,int w,int h,float size,Color c,bool bold){
        var l=new Label{Text=s,Bounds=new Rectangle(x,y,w,h),ForeColor=c,Font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel),UseMnemonic=false};
        Controls.Add(l);return l;
    }
    Button ActionButton(string s,int x,int y,int w,bool primary,EventHandler click){
        var b=new Button{Text=s,Bounds=new Rectangle(x,y,w,44),FlatStyle=FlatStyle.Flat,BackColor=primary?Ink:Color.White,ForeColor=primary?Color.White:Blue,Cursor=Cursors.Hand};
        b.FlatAppearance.BorderSize=0; b.Click+=click;Controls.Add(b);return b;
    }
    public Setup(){
        AutoScaleMode=AutoScaleMode.None;
        SuspendLayout();
        Text="FUEL Free  ·  安装助手"; Icon=Icon.ExtractAssociatedIcon(App.Location);
        Font=new Font("Microsoft YaHei UI",16,GraphicsUnit.Pixel);
        BackColor=Color.White;FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;StartPosition=FormStartPosition.CenterScreen;AutoScroll=true;
        Controls.Add(new PictureBox{Bounds=new Rectangle(32,25,52,52),Image=new Icon(Icon,128,128).ToBitmap(),SizeMode=PictureBoxSizeMode.Zoom});
        TextAt("FUEL Free",99,19,260,37,26,Ink,true);
        TextAt("DeepSeek Harness 插件   /   1.1.4",100,57,375,27,15,Gray,false);
        TextAt("免费开源",490,37,98,29,17,Blue,true);
        foreach(int y in new[]{98,300,446})Controls.Add(new Panel{Bounds=new Rectangle(32,y,568,1),BackColor=Color.FromArgb(228,230,235)});
        TextAt("安装前须知",29,114,305,32,20,Ink,true);
        TextAt("安装器会校验插件包，备份指定配置和 FUEL 数据，再更新当前用户的 desktop 配置。",30,151,572,52,16,Gray,false);
        TextAt("用量和设置主要保存在本机。备份可能含密钥，请妥善保管。模型调用由服务商计费。安装无需激活或加群。",30,207,572,52,16,Gray,false);
        ActionButton("隐私与开源声明",18,255,148,false,delegate{Documents();});
        ActionButton("安装与故障帮助",170,255,148,false,delegate{HelpPage();});
        status=TextAt("",29,324,574,60,16,Ink,false);
        bar=new ProgressBar{Bounds=new Rectangle(32,384,568,5),Style=ProgressBarStyle.Marquee,Visible=false};Controls.Add(bar);
        openHost=new CheckBox{Text="安装完成后打开 DeepSeek Harness",Checked=true,Bounds=new Rectangle(32,398,540,38),ForeColor=Ink};
        Controls.Add(openHost);
        remove=ActionButton("卸载 FUEL",32,461,145,false,delegate{
            bool running=Running();
            if(MessageBox.Show(this,(running?"请先保存工作，确认后将请求退出 Harness。\n":"")+"移除 desktop 中的 FUEL 插件，保留历史和备份。继续吗？","卸载 FUEL",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)Run(true,running);
        });
        remove.ForeColor=Color.FromArgb(177,43,46);remove.FlatAppearance.BorderSize=1;remove.FlatAppearance.BorderColor=Color.FromArgb(222,156,156);
        closeButton=ActionButton("关闭",310,461,112,false,delegate{if(waiting)CancelWait();else Close();});
        install=ActionButton("安装或升级",434,461,166,true,delegate{Run(false,install.Text=="退出并安装");});
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(busy && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;if(waiting)CancelWait();else status.Text="正在处理，请等待操作完成后再关闭。";}};
        var area=Screen.PrimaryScreen.WorkingArea;
        using(var g=Graphics.FromHwnd(IntPtr.Zero))scale=Fit(g.DpiX,area.Width,area.Height);
        ApplyScale(scale);
        Ready();
        ResumeLayout(true);
    }
    static float Fit(float dpi,int width,int height){
        return Math.Max(1f,Math.Min(dpi/96f,Math.Min((width-48)/632f,(height-100)/526f)));
    }
    void ApplyScale(float k){
        ClientSize=new Size((int)(632*k),(int)(526*k));
        var fonts=new Dictionary<Control,Font>();
        foreach(Control c in Controls)fonts[c]=c.Font;
        Font=new Font(Font.FontFamily,16*k,GraphicsUnit.Pixel);
        foreach(Control c in Controls){
            var f=fonts[c];var r=c.Bounds;
            c.Font=new Font(f.FontFamily,f.Size*k,f.Style,GraphicsUnit.Pixel);
            c.Bounds=Rectangle.Round(new RectangleF(r.X*k,r.Y*k,r.Width*k,r.Height*k));
        }
    }
    static bool Running(){
        var hosts=Process.GetProcessesByName("DeepSeek Harness");
        foreach(var p in hosts)p.Dispose();
        return hosts.Length!=0;
    }
    void Ready(){
        bool running=Running();
        install.Text=running?"退出并安装":"安装或升级";
        status.Text=running?"Harness 正在运行。请先保存工作，点击「退出并安装」后，安装器会请求正常退出并自动继续。":"准备就绪。安装完成后，在 Harness 侧栏打开 FUEL。";
    }
    void CancelWait(){
        cancelWait=true;pendingQuit.Cancel();closeButton.Enabled=false;
        status.Text="已取消后续操作。已发出的退出请求无法撤回，请稍候。";
    }
    void Documents(){
        string[] files={"docs/data-lifecycle.zh.md","docs/service-boundaries.zh.md","LICENSE","docs/third-party-notices.md","docs/LiquidGlass-MIT.txt","docs/model-fingerprint-MIT.txt","dist/parser/LICENSE.txt","dist/parser/ThirdPartyNoticeText.txt"};
        using(var f=new Form{Text="FUEL  ·  隐私与开源声明",Width=(int)(650*scale),Height=(int)(490*scale),StartPosition=FormStartPosition.CenterParent,Font=Font,Icon=Icon}){
            var list=new ComboBox{Dock=DockStyle.Top,DropDownStyle=ComboBoxStyle.DropDownList};
            list.Items.AddRange(new[]{"隐私与数据留存","服务与费用边界","FUEL  ·  MIT","第三方声明清单","Liquid Glass  ·  MIT","模型指纹  ·  MIT","TypeScript  ·  许可","TypeScript  ·  第三方声明"});
            var body=new TextBox{Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Dock=DockStyle.Fill,BackColor=Color.White};
            list.SelectedIndexChanged+=delegate{using(var r=new StreamReader(App.GetManifestResourceStream(files[list.SelectedIndex]))){body.Text=r.ReadToEnd().Replace("\r\n","\n").Replace("\n","\r\n");body.Select(0,0);body.ScrollToCaret();}};
            f.Padding=new Padding(16);f.Controls.Add(body);f.Controls.Add(list);list.SelectedIndex=0;f.ShowDialog(this);
        }
    }
    void HelpPage(){
        MessageBox.Show(this,"1. 安装官方 DeepSeek Harness，请先保存工作。\n\n2. 以日常 Windows 用户运行本程序，选择「安装或升级」或「退出并安装」。若仍在等待，右键托盘图标选择退出。不要同时运行其他安装脚本。\n\n3. 成功后默认打开 Harness，在侧栏进入 FUEL，检查版本、历史和设置。无需发送模型请求。\n\n找不到宿主？请检查官方安装路径。遇到失败，请先保留 .dsh 下的 fuel-backups 目录（自定义 DSH_HOME 时在该目录下）。不要公开备份或密钥。\n\n帮助与反馈  ·  QQ 群 1139782541","FUEL  ·  安装帮助");
    }
    async void Run(bool uninstall,bool allowQuit){
        if(busy)return;
        busy=true;openHost.Enabled=install.Enabled=remove.Enabled=false;bar.Visible=true;status.ForeColor=Ink;
        try{
            if(Running()){
                if(!allowQuit){Ready();return;}
                waiting=true;cancelWait=false;closeButton.Text="取消等待";
                status.Text="正在请求 Harness 正常退出。退出后会自动继续，无需再次点击。";
                pendingQuit=new CancellationTokenSource();
                var token=pendingQuit.Token;
                var quit=Task.Run(delegate{RequestQuit(token);});
                for(int i=0;!cancelWait && (Running() || !quit.IsCompleted);i++){
                    if(i==10)status.Text="正在等待 Harness 退出。若仍在后台，请右键任务栏右下角的 Harness 托盘图标，选择「退出」。";
                    if(i>=240){pendingQuit.Cancel();Ready();status.Text="等待超时，未更改插件。请检查是否有未保存的任务或其他正在使用 Harness 的会话。";return;}
                    await Task.Delay(500);
                }
                if(cancelWait){Ready();status.Text="已取消，未更改插件。";return;}
            }
            waiting=false;closeButton.Text="关闭";closeButton.Enabled=false;
            status.Text="正在检查宿主、备份和处理插件，请稍候…";
            await Task.Run(delegate{Execute(uninstall);});
            install.Text="安装或升级";
            status.ForeColor=Color.FromArgb(16,112,76);
            status.Text=uninstall?"已卸载插件，保留历史与备份。可关闭此窗口。":"已安装 FUEL Free 1.1.4。重新打开 Harness，在侧栏进入 FUEL，核对版本、历史与设置。";
            if(!uninstall && openHost.Checked){
                try{
                    var folder=HostDirectory();
                    var application=Path.Combine(folder,"DeepSeek Harness.exe");
                    if(!File.Exists(application))throw new FileNotFoundException();
                    using(var started=Process.Start(new ProcessStartInfo(application){UseShellExecute=false,WorkingDirectory=folder})){
                        status.Text="安装成功，正在打开 Harness。请在侧栏点击 FUEL。";
                    }
                }catch(Exception){status.Text="安装已成功。未能自动启动，请手动打开 DeepSeek Harness。";}
            }
        }catch(Exception e){
            if(Running()){Ready();return;}
            status.ForeColor=Color.Firebrick;
            status.Text=e.Message.Length<58?e.Message:"操作未完成，请查看错误详情并保留备份。";
            if(e.Message.Length>=58)MessageBox.Show(this,e.Message,"FUEL  ·  操作未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }finally{if(pendingQuit!=null){pendingQuit.Dispose();pendingQuit=null;}waiting=busy=false;closeButton.Text="关闭";openHost.Enabled=closeButton.Enabled=install.Enabled=remove.Enabled=true;bar.Visible=false;}
    }
    // Restart Manager: register only the verified desktop process by PID and creation time.
    // No force flag, service or file registrations, and no process termination fallback.
    [StructLayout(LayoutKind.Sequential)] struct Target {public int pid;public System.Runtime.InteropServices.ComTypes.FILETIME birth;}
    [DllImport("rstrtmgr.dll",CharSet=CharSet.Unicode)]static extern int RmStartSession(out uint handle,uint flags,StringBuilder key);
    [DllImport("rstrtmgr.dll")]static extern int RmRegisterResources(uint handle,uint files,IntPtr names,uint count,Target[] apps,uint services,IntPtr serviceNames);
    [DllImport("rstrtmgr.dll")]static extern int RmShutdown(uint handle,uint flags,IntPtr callback);
    [DllImport("rstrtmgr.dll")]static extern int RmEndSession(uint handle);
    static void RequestQuit(CancellationToken token){
        try{
            string expected=Path.Combine(HostDirectory(),"DeepSeek Harness.exe");
            int session=Process.GetCurrentProcess().SessionId;
            Target? target=null;
            using(var query=new ManagementObjectSearcher("SELECT ProcessId,ParentProcessId,CommandLine FROM Win32_Process WHERE Name='DeepSeek Harness.exe'"))
            using(var rows=query.Get()){
                var ids=new HashSet<uint>();
                foreach(ManagementObject row in rows)ids.Add((uint)row["ProcessId"]);
                foreach(ManagementObject row in rows){
                    var cmd=row["CommandLine"] as string;
                    if(ids.Contains((uint)row["ParentProcessId"]) || String.IsNullOrEmpty(cmd) || cmd.Contains("--type=") || cmd.Contains("--expose-internals") || cmd.Contains("cli.js"))continue;
                    using(var p=Process.GetProcessById((int)(uint)row["ProcessId"])){
                        if(p.SessionId!=session || !String.Equals(p.MainModule.FileName,expected,StringComparison.OrdinalIgnoreCase))continue;
                        if(target.HasValue)return;
                        long time=p.StartTime.ToFileTimeUtc();
                        target=new Target{pid=p.Id,birth=new System.Runtime.InteropServices.ComTypes.FILETIME{dwLowDateTime=(int)time,dwHighDateTime=(int)(time>>32)}};
                    }
                }
            }
            if(!target.HasValue || token.IsCancellationRequested)return;
            uint handle;
            if(RmStartSession(out handle,0,new StringBuilder(33))!=0)return;
            try{
                if(RmRegisterResources(handle,0,IntPtr.Zero,1,new[]{target.Value},0,IntPtr.Zero)==0 && !token.IsCancellationRequested)
                    RmShutdown(handle,0,IntPtr.Zero);
            }finally{RmEndSession(handle);}
        }catch(Exception){ /* Unknown or inaccessible target: wait for manual exit. */ }
    }
    static string HostDirectory(){
        foreach(var root in new[]{Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs"),Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)}){
            var path=Path.Combine(root,"DeepSeek Harness");
            if(File.Exists(Path.Combine(path,@"resources\runtime\cli\bin\dsh.cmd")))return path;
        }
        throw new Exception("未找到官方 Harness。请安装官方桌面版，非标准路径请使用手动安装包。");
    }
    static void Execute(bool uninstall){
        if(Running())throw new Exception("请完全退出 DeepSeek Harness。");
        var cli=Path.Combine(HostDirectory(),@"resources\runtime\cli\bin\dsh.cmd");
        var dir=Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),"Fuel-"+Guid.NewGuid().ToString("N"))).FullName;
        var locks=new List<FileStream>();
        try{
            foreach(var file in new[]{Package,"fuel-installer-common.ps1","install-fuel.ps1","uninstall-fuel.ps1","launch.ps1","SHA256SUMS.txt"}){
                string dest=Path.Combine(dir,file);
                using(var output=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None)){
                    if(file=="SHA256SUMS.txt"){
                        byte[] data=Encoding.ASCII.GetBytes(Digest+"  "+Package+"\r\n");output.Write(data,0,data.Length);
                    }else using(var src=App.GetManifestResourceStream(file))src.CopyTo(output);
                }
                var locked=File.OpenRead(dest);locks.Add(locked);
                if(file==Package)using(var sha=SHA256.Create()){
                    if(BitConverter.ToString(sha.ComputeHash(locked)).Replace("-","").ToLowerInvariant()!=Digest)throw new Exception("插件包校验失败，请重新下载官方安装包。");
                }
            }
            var info=new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe"),
                "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File .\\launch.ps1 "+(uninstall?"uninstall":"install")){
                WorkingDirectory=dir,CreateNoWindow=true,UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true,StandardErrorEncoding=Encoding.UTF8,StandardOutputEncoding=Encoding.UTF8};
            info.EnvironmentVariables["DSH_CLI"]=cli;
            using(var p=Process.Start(info)){
                string err=null;
                p.OutputDataReceived+=delegate{};
                p.ErrorDataReceived+=delegate(object sender,DataReceivedEventArgs e){if(e.Data!=null && e.Data.StartsWith("[FUEL] "))err=e.Data.Substring(7);};
                p.BeginOutputReadLine();p.BeginErrorReadLine();p.WaitForExit();
                if(p.ExitCode!=0)throw new Exception(err??"操作未完成。请检查 Windows PowerShell 和系统策略，保留已有备份。");
            }
        }finally{
            foreach(var f in locks){f.Dispose();try{File.Delete(f.Name);}catch(IOException){}}
            try{Directory.Delete(dir,false);}catch(IOException){}
        }
    }
}
