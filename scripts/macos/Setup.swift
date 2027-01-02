import AppKit
import Foundation

func tr(_ zh:String,_ en:String)->String { Locale.preferredLanguages.first?.hasPrefix("zh") == true ? zh : en }
let supported = ["0.2.2-rc.5","0.3.0-rc.1","0.3.0-rc.4","0.4.0-rc.2"]
let fm = FileManager.default
let resources = Bundle.main.resourceURL!
let ink = NSColor(srgbRed: 0.09, green: 0.10, blue: 0.13, alpha: 1)
let blue = NSColor(srgbRed: 0.15, green: 0.32, blue: 0.91, alpha: 1)
let muted = NSColor(srgbRed: 0.28, green: 0.33, blue: 0.42, alpha: 1)
let line = NSColor(srgbRed: 0.88, green: 0.90, blue: 0.94, alpha: 1)
let fuelVersion = Bundle.main.object(forInfoDictionaryKey: "FuelVersion") as! String
final class Canvas: NSView {
    override var isFlipped: Bool { true }
    override var isOpaque: Bool { true }
    override func draw(_ rect:NSRect){ NSColor.white.setFill(); rect.fill() }
}

final class Setup: NSObject, NSApplicationDelegate, NSWindowDelegate {
    let view = Canvas(frame: NSRect(x:0,y:0,width:632,height:526))
    var window: NSWindow!
    var status: NSTextField!
    var primary: NSButton!
    var remove: NSButton!
    var close: NSButton!
    let reopen = NSButton(checkboxWithTitle:tr("安装完成后打开 DeepSeek Harness","Open DeepSeek Harness after setup"),target:nil,action:nil)
    let bar = NSProgressIndicator(frame:NSRect(x:32,y:382,width:568,height:6))
    var busy = false
    var waiting = false
    var delayed = false
    var timer: Timer?
    var host: URL? {
        let paths = ["/Applications",NSHomeDirectory()+"/Applications"]
        let candidates = paths.map { URL(fileURLWithPath:$0+"/DeepSeek Harness.app") } + running.compactMap { $0.bundleURL }
        return candidates.first { $0.lastPathComponent == "DeepSeek Harness.app" && fm.isExecutableFile(atPath:cli($0).path) }
    }
    func cli(_ url:URL)->URL { url.appendingPathComponent("Contents/Resources/runtime/cli/bin/dsh") }
    var running: [NSRunningApplication] {
        NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.lastPathComponent == "DeepSeek Harness.app" && !$0.isTerminated }
    }
    @discardableResult func label(_ s:String,_ x:Int,_ y:Int,_ w:Int,_ h:Int,_ size:CGFloat,_ color:NSColor = ink,_ bold:Bool = false)->NSTextField {
        let v = NSTextField(wrappingLabelWithString:s)
        v.frame = NSRect(x:x,y:y,width:w,height:h)
        v.font = .systemFont(ofSize:size,weight:bold ? .semibold : .regular)
        v.textColor = color
        view.addSubview(v)
        return v
    }
    func title(_ b:NSButton,_ text:String,_ color:NSColor){
        b.attributedTitle = NSAttributedString(string:text,attributes:[.foregroundColor:color,.font:NSFont.systemFont(ofSize:16,weight:.medium)])
        b.setAccessibilityLabel(text)
    }
    @discardableResult func button(_ s:String,_ x:Int,_ y:Int,_ w:Int,_ action:Selector,_ color:NSColor = blue,_ bg:NSColor = .white)->NSButton {
        let b = NSButton(title:s,target:self,action:action)
        b.frame = NSRect(x:x,y:y,width:w,height:44)
        b.isBordered = false
        b.wantsLayer = true
        b.layer?.backgroundColor = bg.cgColor
        b.layer?.cornerRadius = 8
        title(b,s,color)
        view.addSubview(b)
        return b
    }
    func applicationDidFinishLaunching(_ notification:Notification){
        window = NSWindow(contentRect:view.bounds,styleMask:[.titled,.closable,.miniaturizable],backing:.buffered,defer:false)
        window.delegate = self
        window.title = tr("FUEL Free  ·  安装助手","FUEL Free  ·  Setup")
        window.appearance = NSAppearance(named:.aqua)
        window.contentView = view
        window.backgroundColor = .white
        let logo = NSImageView(frame:NSRect(x:32,y:25,width:52,height:52))
        logo.image = NSImage(contentsOf:resources.appendingPathComponent("logo.png"))
        logo.imageScaling = .scaleProportionallyUpOrDown
        view.addSubview(logo)
        label("FUEL Free",99,18,320,37,26,ink,true)
        label(tr("DeepSeek Harness 插件   /   ","DeepSeek Harness plugin   /   ")+fuelVersion,100,56,380,28,15,muted)
        label(tr("免费开源","Free · MIT"),492,37,110,30,17,blue,true)
        for y in [98,300,446] {
            let rule = NSView(frame:NSRect(x:32,y:y,width:568,height:1))
            rule.wantsLayer = true
            rule.layer?.backgroundColor = line.cgColor
            view.addSubview(rule)
        }
        label(tr("安装前须知","Before you install"),30,113,500,32,20,ink,true)
        label(tr("安装器会校验插件包，备份指定配置和 FUEL 数据，再更新当前用户的 desktop 配置。","Setup verifies the package, backs up selected settings and FUEL data, then updates your desktop profile."),30,151,572,50,16,muted)
        label(tr("用量与设置保存在本机。API 密钥由钥匙串保护，旧备份可能含明文。模型调用由服务商计费，无需激活或加群。","Usage stays local. Keychain protects API keys. Old backups may contain plaintext. Model providers bill separately."),30,205,572,50,16,muted)
        button(tr("隐私与开源声明","Privacy & licenses"),18,253,166,#selector(privacy))
        button(tr("安装与故障帮助","Setup help"),186,253,148,#selector(help))
        status = label("",30,318,572,64,16)
        bar.isIndeterminate = true
        bar.isDisplayedWhenStopped = false
        view.addSubview(bar)
        reopen.state = .on
        reopen.frame = NSRect(x:32,y:398,width:550,height:36)
        reopen.font = .systemFont(ofSize:16)
        view.addSubview(reopen)
        remove = button(tr("卸载 FUEL","Uninstall FUEL"),32,461,145,#selector(uninstall),.systemRed)
        remove.layer?.borderWidth = 1
        remove.layer?.borderColor = NSColor.systemRed.withAlphaComponent(0.4).cgColor
        close = button(tr("关闭","Close"),310,461,112,#selector(cancel))
        primary = button(tr("安装或升级","Install or update"),434,461,166,#selector(install),.white,ink)
        window.center()
        ready()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
        if CommandLine.arguments.contains("--preview"){
            ready(tr("准备就绪。安装完成后，在 Harness 侧栏打开 FUEL。","Ready. Open FUEL in the Harness sidebar after setup."))
            view.displayIfNeeded()
            guard let bitmap = view.bitmapImageRepForCachingDisplay(in:view.bounds) else { exit(2) }
            view.cacheDisplay(in:view.bounds,to:bitmap)
            guard let png = bitmap.representation(using:.png,properties:[:]) else { exit(3) }
            FileHandle.standardOutput.write(png)
            exit(0)
        }
    }
    func ready(_ message:String? = nil){
        timer?.invalidate()
        busy = false
        delayed = false
        waiting = false
        bar.stopAnimation(nil)
        for b in [primary!,remove!,close!,reopen] { b.isEnabled = true }
        title(close,tr("关闭","Close"),blue)
        title(primary,running.isEmpty ? tr("安装或升级","Install or update") : tr("退出并安装","Quit and install"),.white)
        status.stringValue = message ?? (host == nil ? tr("请先将 DeepSeek Harness 放入「应用程序」并启动一次，再安装 FUEL。","Move DeepSeek Harness to Applications and launch it once.") : running.isEmpty ? tr("准备就绪。安装完成后，在 Harness 侧栏打开 FUEL。","Ready. Open FUEL in the Harness sidebar after setup.") : tr("请先保存工作。点击「退出并安装」后将请求 Harness 正常退出并自动继续。","Save your work. Setup will ask Harness to quit and continue automatically."))
    }
    func document(_ name:String){
        let window2 = NSWindow(contentRect:NSRect(x:0,y:0,width:610,height:460),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
        window2.title = name
        let scroll = NSScrollView(frame:window2.contentView!.bounds)
        scroll.hasVerticalScroller = true
        let body = NSTextView(frame:scroll.contentView.bounds)
        body.isEditable = false
        body.isVerticallyResizable = true
        body.autoresizingMask = [.width]
        body.textContainerInset = NSSize(width:18,height:16)
        body.textContainer?.widthTracksTextView = true
        body.font = .systemFont(ofSize:16)
        body.string = (try? String(contentsOf:resources.appendingPathComponent(name+".txt"),encoding:.utf8)) ?? tr("无法读取文档，请重新获取安装包。","Document unavailable. Download setup again.")
        scroll.documentView = body
        window2.contentView = scroll
        window2.isReleasedWhenClosed = false
        window2.center()
        window.addChildWindow(window2, ordered:.above)
        window2.makeKeyAndOrderFront(nil)
    }
    @objc func privacy(){document(tr("隐私与开源声明","Privacy & licenses"))}
    @objc func help(){document(tr("安装与故障帮助","Setup help"))}
    @objc func cancel(){ if waiting { ready(tr("已取消后续操作。已经发出的退出请求无法撤回。","Cancelled. An exit request already sent cannot be recalled.")) } else if !busy || delayed { window.close() } }
    @objc func install(){start(false)}
    @objc func uninstall(){
        let a = NSAlert()
        a.messageText = tr("卸载 FUEL？","Uninstall FUEL?")
        a.informativeText = tr("请先保存工作。将请求退出 Harness，移除插件并保留历史、备份及钥匙串密钥。","Save your work. Setup will ask Harness to quit and remove the plugin. History, backups and Keychain items remain.")
        a.addButton(withTitle:tr("取消","Cancel"))
        a.addButton(withTitle:tr("卸载 FUEL","Uninstall FUEL"))
        if a.runModal() == .alertSecondButtonReturn { start(true) }
    }
    func start(_ deleting:Bool){
        guard !busy, let app = host else { ready(tr("未找到桌面版命令。请检查 Harness 安装位置及版本。","Desktop command missing. Check the installation path and version."));return }
        busy = true
        primary.isEnabled = false
        remove.isEnabled = false
        reopen.isEnabled = false
        bar.startAnimation(nil)
        if !deleting {
            status.stringValue = tr("正在检查宿主版本…","Checking Harness version…")
            close.isEnabled = false
            let check = Process(), output = Pipe()
            check.executableURL = cli(app)
            check.arguments = ["--version"]
            check.standardOutput = output
            check.standardError = FileHandle.nullDevice
            check.terminationHandler = { process in
                let bytes = output.fileHandleForReading.readDataToEndOfFile()
                let found = String(decoding:bytes,as:UTF8.self).trimmingCharacters(in:.whitespacesAndNewlines)
                DispatchQueue.main.async {
                    self.timer?.invalidate()
                    self.close.isEnabled = true
                    let report = "Harness " + String(found.prefix(50)) + " · " + tr("支持版本 ","Supported ") + supported.joined(separator:", ")
                    guard process.terminationStatus == 0 && supported.contains(found) else {
                        self.ready(report + tr("。请核对宿主版本，未安装。",". Check your version. No changes made."));return
                    }
                    let alert = NSAlert()
                    alert.messageText = tr("继续安装？","Continue installing?")
                    alert.informativeText = report
                    alert.addButton(withTitle:tr("继续","Continue"))
                    alert.addButton(withTitle:tr("取消","Cancel"))
                    if alert.runModal() == .alertFirstButtonReturn { self.proceed(app,false) } else { self.ready() }
                }
            }
            do { try check.run() } catch { ready(tr("无法核对桌面版版本。","Cannot verify Desktop version."));return }
            timer=Timer.scheduledTimer(withTimeInterval:12,repeats:false){ _ in if check.isRunning { check.terminate() } }
            return
        }
        proceed(app,deleting)
    }
    func proceed(_ app:URL,_ deleting:Bool){
        if running.isEmpty { execute(app,deleting);return }
        waiting = true
        title(close,tr("取消等待","Cancel wait"),blue)
        status.stringValue = tr("正在请求 Harness 正常退出，请保存工作并处理可能出现的确认提示。","Requesting a normal exit. Save your work and review any prompts.")
        for item in running { item.terminate() }
        let deadline = Date().addingTimeInterval(60)
        timer = Timer.scheduledTimer(withTimeInterval:0.5,repeats:true){ [weak self] t in
            guard let s = self, s.waiting else { t.invalidate();return }
            if s.running.isEmpty { t.invalidate();s.execute(app,deleting) }
            else if Date() > deadline { s.ready(tr("等待超时，未修改插件。请先保存工作并用 Command + Q 退出 Harness。","Timed out. No plugin changes made. Use Command + Q and try again.")) }
        }
    }
    func execute(_ app:URL,_ deleting:Bool){
        waiting = false
        title(close,tr("关闭","Close"),blue)
        close.isEnabled = false
        status.stringValue = tr("正在校验、备份并处理插件，请稍候…","Checking the package and backing up your data…")
        let p = Process()
        p.executableURL = URL(fileURLWithPath:"/bin/bash")
        p.arguments = [resources.appendingPathComponent("manage.sh").path,deleting ? "remove":"add",cli(app).path]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        p.terminationHandler = { process in
            DispatchQueue.main.async {
                let code = process.terminationStatus
                if code != 0 {
                    let reasons:[Int32:String] = [18:tr("宿主版本发生变化，请核对兼容性。","Host version changed. Check compatibility."),10:tr("请先打开一次 Harness 初始化桌面配置，再退出重试。","Launch Harness once, quit it and try again."),12:tr("配置路径含符号链接，已停止。","Stopped because a profile path is a symlink."),13:tr("安装包校验失败，请重新下载。","Checksum mismatch. Download setup again."),14:tr("无法读取桌面配置，请检查宿主是否已退出及版本是否兼容。","Check the host version and quit Harness before retrying."),16:tr("宿主未完成操作。请保留备份，检查版本和网络。","Operation incomplete. Keep backups and check network and host version."),17:tr("未能确认插件状态，请重新打开 Harness 核对。","Could not confirm the plugin state. Check Harness.")]
                    self.ready(reasons[code] ?? tr("操作未完成（\(code)）。请检查磁盘空间、文件权限与备份。","Operation incomplete (\(code)). Check disk space and permissions."))
                } else if deleting { self.ready(tr("已卸载 FUEL，历史、备份和钥匙串密钥已保留。","Uninstalled. History, backups and Keychain items remain.")) }
                else {
                    self.ready(tr("已安装 FUEL Free ","Installed FUEL Free ")+fuelVersion+tr("。请在 Harness 侧栏打开 FUEL。",". Open FUEL in the Harness sidebar."))
                    if self.reopen.state == .on {
                        NSWorkspace.shared.openApplication(at:app,configuration:.init()){ _,err in
                            if err != nil { DispatchQueue.main.async { self.ready(tr("已安装。请手动打开 DeepSeek Harness。","Installed. Open DeepSeek Harness manually.")) } }
                        }
                    }
                }
            }
        }
        do { try p.run() } catch { ready(tr("无法启动安装任务，请重新获取完整安装包。","Unable to start setup. Download the complete package again."));return }
        timer = Timer.scheduledTimer(withTimeInterval:180,repeats:false){ [weak self] _ in
            guard let s = self, p.isRunning else { return }
            s.delayed = true
            s.status.stringValue = tr("等待超时，尚未确认结果。关闭助手不会中断后台任务。请检查网络，等待任务结束后再打开 Harness，切勿重复安装。","Timed out. Closing this window will leave the task running. Check your connection and wait before restarting Harness or retrying.")
            s.close.isEnabled = true
        }
    }
    func windowShouldClose(_ sender:NSWindow)->Bool { !busy || delayed }
    func applicationShouldTerminate(_ sender:NSApplication)->NSApplication.TerminateReply { busy && !delayed ? .terminateCancel : .terminateNow }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
}
let application = NSApplication.shared
let delegate = Setup()
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
