using System;
using System.IO;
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
[assembly: AssemblyVersion("1.1.3.1")]
[assembly: AssemblyFileVersion("1.1.3.1")]

class Setup : Form {
    const string Package="dsh-fuel-1.1.3.tgz";
    const string Digest="14f22c36f7aaac5829b527bb64b43a58ca958ed16a24cd51b83646fc7653af59";
    static readonly Assembly App=typeof(Setup).Assembly;
    static readonly Color Ink=Color.FromArgb(23,24,29), Gray=Color.FromArgb(82,89,102), Blue=Color.FromArgb(45,84,220);
    readonly Button install, remove;
    readonly Label status;
    readonly ProgressBar bar;
    bool busy;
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
        var b=new Button{Text=s,Bounds=new Rectangle(x,y,w,38),FlatStyle=FlatStyle.Flat,BackColor=primary?Ink:Color.White,ForeColor=primary?Color.White:Blue,Cursor=Cursors.Hand};
        b.FlatAppearance.BorderSize=0; b.Click+=click;Controls.Add(b);return b;
    }
    public Setup(){
        AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
        SuspendLayout();
        Text="FUEL Free  ·  安装助手";Icon=Icon.ExtractAssociatedIcon(App.Location);
        Font=new Font("Microsoft YaHei UI",14,GraphicsUnit.Pixel);
        BackColor=Color.White;ClientSize=new Size(548,462);FormBorderStyle=FormBorderStyle.FixedSingle;
        MaximizeBox=false;StartPosition=FormStartPosition.CenterScreen;AutoScroll=true;
        Controls.Add(new PictureBox{Bounds=new Rectangle(30,26,48,48),Image=new Icon(Icon,48,48).ToBitmap(),SizeMode=PictureBoxSizeMode.Zoom});
        TextAt("FUEL Free",92,22,210,32,23,Ink,true);
        TextAt("DeepSeek Harness 插件   /   1.1.3",93,56,360,23,13,Gray,false);
        TextAt("免费开源",444,36,90,26,15,Blue,true);
        foreach(int y in new[]{96,290,392})Controls.Add(new Panel{Bounds=new Rectangle(30,y,488,1),BackColor=Color.FromArgb(228,230,235)});
        TextAt("安装前须知",28,114,305,28,17,Ink,true);
        TextAt("先保存工作并完全退出 Harness。安装器会校验插件包，备份指定配置与 FUEL 数据，再更新当前用户的 desktop 配置。",29,151,492,50,14,Gray,false);
        TextAt("用量与设置主要保存在本机，备份可能含密钥，请妥善保管。模型调用由服务商计费。安装无需激活或加入 QQ 群。",29,204,492,48,14,Gray,false);
        ActionButton("隐私与开源声明",18,247,125,false,delegate{Documents();});
        ActionButton("安装与故障帮助",150,247,128,false,delegate{HelpPage();});
        status=TextAt("准备就绪。点击安装后将检查宿主状态。",29,312,492,52,14,Ink,false);
        bar=new ProgressBar{Bounds=new Rectangle(30,368,488,4),Style=ProgressBarStyle.Marquee,Visible=false}; Controls.Add(bar);
        remove=ActionButton("卸载插件",18,406,90,false,delegate{if(MessageBox.Show(this,"仅移除 desktop 中的 FUEL 插件，保留历史和备份。继续吗？","卸载 FUEL",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes)Run(true);});
        ActionButton("关闭",287,406,80,false,delegate{Close();});
        install=ActionButton("安装或升级",375,406,143,true,delegate{Run(false);});
        FormClosing+=delegate(object sender,FormClosingEventArgs e){if(busy && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;status.Text="正在处理，请等待操作完成后再关闭。";}};
        ResumeLayout(true);
    }
    void Documents(){
        string[] files={"docs/data-lifecycle.zh.md","docs/service-boundaries.zh.md","LICENSE","docs/third-party-notices.md","docs/LiquidGlass-MIT.txt","docs/model-fingerprint-MIT.txt","dist/parser/LICENSE.txt","dist/parser/ThirdPartyNoticeText.txt"};
        using(var f=new Form{Text="FUEL  ·  隐私与开源声明",Width=740,Height=560,StartPosition=FormStartPosition.CenterParent,Font=Font,Icon=Icon}){
            var list=new ComboBox{Dock=DockStyle.Top,DropDownStyle=ComboBoxStyle.DropDownList};
            list.Items.AddRange(new[]{"隐私与数据留存","服务与费用边界","FUEL  ·  MIT","第三方声明清单","Liquid Glass  ·  MIT","模型指纹  ·  MIT","TypeScript  ·  许可","TypeScript  ·  第三方声明"});
            var body=new TextBox{Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical,Dock=DockStyle.Fill,BackColor=Color.White};
            list.SelectedIndexChanged+=delegate{using(var r=new StreamReader(App.GetManifestResourceStream(files[list.SelectedIndex]))){body.Text=r.ReadToEnd().Replace("\r\n","\n").Replace("\n","\r\n");body.Select(0,0);body.ScrollToCaret();}};
            f.Padding=new Padding(16);f.Controls.Add(body);f.Controls.Add(list);list.SelectedIndex=0;f.ShowDialog(this);
        }
    }
    void HelpPage(){
        MessageBox.Show(this,"1. 安装官方 DeepSeek Harness，首次打开后正常退出，检查系统托盘。\n\n2. 以日常 Windows 用户运行本程序，选择「安装或升级」。不要同时运行其他安装脚本。\n\n3. 完成后重新打开 Harness，在侧栏进入 FUEL，检查版本、历史和设置。无需发送模型请求。\n\n找不到宿主？请检查官方安装路径。遇到失败，请先保留 .dsh 下的 fuel-backups 目录（自定义 DSH_HOME 时在该目录下）。不要公开备份或密钥。\n\n帮助与反馈  ·  QQ 群 1139782541","FUEL  ·  安装帮助");
    }
    async void Run(bool uninstall){
        busy=true;install.Enabled=remove.Enabled=false;bar.Visible=true;status.ForeColor=Ink;
        status.Text="正在检查宿主、备份和处理插件，请稍候…";
        try{
            await Task.Run(delegate{Execute(uninstall);});
            status.ForeColor=Color.FromArgb(16,112,76);
            status.Text=uninstall?"已卸载插件，保留历史与备份。可关闭此窗口。":"已安装 FUEL Free 1.1.3。请重新打开 Harness，在侧栏进入 FUEL，核对版本、历史与设置。";
        }catch(Exception e){
            status.ForeColor=Color.Firebrick;
            status.Text=e.Message.Length<75?e.Message:"操作未完成，请查看错误详情并保留备份。";
            if(e.Message.Length>=75)MessageBox.Show(this,e.Message,"FUEL  ·  操作未完成",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        }finally{busy=false;install.Enabled=remove.Enabled=true;bar.Visible=false;}
    }
    static void Execute(bool uninstall){
        if(Process.GetProcessesByName("DeepSeek Harness").Length!=0)throw new Exception("请先保存工作并完全退出 DeepSeek Harness（包括系统托盘），再重试。");
        string cli=null;
        foreach(var root in new[]{Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs"),Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles)}){
            var path=Path.Combine(root,@"DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd");
            if(File.Exists(path)){cli=path;break;}
        }
        if(cli==null)throw new Exception("未找到官方 Harness。请安装官方桌面版，非标准路径请使用手动安装包。");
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
