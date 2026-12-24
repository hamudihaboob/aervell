// The <msix> element names the identity package in identity/AppxManifest.xml (scripts/identity.ps1 registers it).
// Without that package registered, Windows ignores the element and the exe runs unpackaged as before.
const MANIFEST: &str = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="0.0.1.0" name="TaskbarStudio.GlassSpike" />
  <msix xmlns="urn:schemas-microsoft-com:msix.v1" publisher="CN=Taskbar Studio Dev" packageName="TaskbarStudio.GlassSpike" applicationId="GlassSpike" />
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0"
        processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*" />
    </dependentAssembly>
  </dependency>
</assembly>
"#;

fn main() {
    let file = std::path::Path::new(&std::env::var("OUT_DIR").unwrap()).join("app.manifest");
    std::fs::write(&file, MANIFEST).expect("app manifest");
    for arg in ["/MANIFEST:EMBED".into(), "/MANIFESTUAC:NO".into(), format!("/MANIFESTINPUT:{}", file.display())] {
        println!("cargo:rustc-link-arg-bin=glass-spike={arg}");
    }
    let windows = tauri_build::WindowsAttributes::new_without_app_manifest();
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows)).expect("tauri build");
}
