#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn temporary_profile_escapes_keys_and_uses_exact_ssid_bytes() {
        let xml = profile(b"A&B", "a<bcde&f", "WPA2PSK").unwrap();
        assert!(xml.contains("<hex>412642</hex>"));
        assert!(xml.contains("a&lt;bcde&amp;f"));
        assert!(profile(b"home", "short", "WPA2PSK").is_err());
    }
    #[test]
    fn projection_accepts_only_named_topologies() {
        assert!(topology("extend").is_ok());
        assert!(topology("invalid").is_err());
    }
}

// Control Center hardware pickers. No background scans or persistent credentials.
use serde::Serialize;
use windows::Win32::{Devices::Display::*, Foundation::HANDLE, NetworkManagement::WiFi::*};
use windows::core::{GUID, PCWSTR};

fn topology(mode: &str) -> Result<SET_DISPLAY_CONFIG_FLAGS, String> {
    match mode {
        "internal" => Ok(SDC_TOPOLOGY_INTERNAL),
        "duplicate" => Ok(SDC_TOPOLOGY_CLONE),
        "extend" => Ok(SDC_TOPOLOGY_EXTEND),
        "external" => Ok(SDC_TOPOLOGY_EXTERNAL),
        _ => Err("Unknown display mode".into()),
    }
}

#[tauri::command]
pub async fn project_mode(mode: String) -> Result<(), String> {
    let flags = topology(&mode)?;
    for action in [SDC_VALIDATE, SDC_APPLY] {
        if unsafe { SetDisplayConfig(None, None, flags | action) } != 0 {
            return Err("This display configuration is unavailable.".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub fn power_status() -> Option<bool> {
    use windows::Win32::System::Power::*;
    let mut status = SYSTEM_POWER_STATUS::default();
    unsafe { GetSystemPowerStatus(&mut status) }.ok()?;
    Some(status.SystemStatusFlag == 1)
}

struct Client(HANDLE);
impl Drop for Client {
    fn drop(&mut self) {
        unsafe {
            let _ = WlanCloseHandle(self.0, None);
        }
    }
}

fn check(code: u32) -> Result<(), String> {
    match code {
        0 => Ok(()),
        5 => Err("Allow location access for desktop apps to see Wi-Fi networks.".into()),
        _ => Err(std::io::Error::from_raw_os_error(code as i32).to_string()),
    }
}

#[derive(Serialize)]
pub struct Network {
    id: String,
    #[serde(rename = "adapter")]
    interface: String,
    ssid: String,
    security: i32,
    name: String,
    quality: u32,
    connected: bool,
    kind: &'static str,
    #[serde(skip)]
    adapter: GUID,
    #[serde(skip)]
    raw: WLAN_AVAILABLE_NETWORK,
}

impl Client {
    fn open() -> Result<Self, String> {
        let mut h = HANDLE::default();
        check(unsafe { WlanOpenHandle(2, None, &mut 0, &mut h) })?;
        Ok(Self(h))
    }

    fn list(&self, scan: bool) -> Result<Vec<Network>, String> {
        let mut interfaces = std::ptr::null_mut();
        let mut rows = Vec::new();
        // Both Native Wi-Fi lists are variable-length arrays allocated by Windows.
        // Copy values out before freeing the parent buffer.
        let adapters = unsafe {
            check(WlanEnumInterfaces(self.0, None, &mut interfaces))?;
            let items = std::slice::from_raw_parts(
                std::ptr::addr_of!((*interfaces).InterfaceInfo).cast::<WLAN_INTERFACE_INFO>(),
                (*interfaces).dwNumberOfItems as usize,
            )
            .to_vec();
            WlanFreeMemory(interfaces.cast());
            items
        };
        let mut failure = None;
        for info in adapters {
            let adapter = info.InterfaceGuid;
            let mut list = std::ptr::null_mut();
            unsafe {
                if scan {
                    let _ = WlanScan(self.0, &adapter, None, None, None);
                }
                if let Err(e) = check(WlanGetAvailableNetworkList(
                    self.0, &adapter, 0, None, &mut list,
                )) {
                    failure = Some(e);
                    continue;
                }
                let items = std::slice::from_raw_parts(
                    std::ptr::addr_of!((*list).Network).cast::<WLAN_AVAILABLE_NETWORK>(),
                    (*list).dwNumberOfItems as usize,
                );
                for raw in items {
                    let ssid = ssid_bytes(raw);
                    if ssid.is_empty() {
                        continue;
                    }
                    let auth = raw.dot11DefaultAuthAlgorithm;
                    let kind = if !raw.bNetworkConnectable.as_bool() {
                        "unavailable"
                    } else if raw.dwFlags & WLAN_AVAILABLE_NETWORK_HAS_PROFILE != 0 {
                        "saved"
                    } else if !raw.bSecurityEnabled.as_bool() && auth == DOT11_AUTH_ALGO_80211_OPEN
                    {
                        "open"
                    } else if raw.dot11DefaultCipherAlgorithm == DOT11_CIPHER_ALGO_CCMP
                        && auth == DOT11_AUTH_ALGO_RSNA_PSK
                    {
                        "WPA2PSK"
                    } else if raw.dot11DefaultCipherAlgorithm == DOT11_CIPHER_ALGO_CCMP
                        && auth == DOT11_AUTH_ALGO_WPA3_SAE
                    {
                        "WPA3SAE"
                    } else {
                        "advanced"
                    };
                    rows.push(Network {
                        interface: format!("{adapter:?}"),
                        ssid: format!("{ssid:x?}"),
                        security: auth.0,
                        id: format!(
                            "{adapter:?}:{ssid:x?}:{}:{}:{kind}:{:?}",
                            auth.0,
                            raw.dot11DefaultCipherAlgorithm.0,
                            &raw.strProfileName[..raw
                                .strProfileName
                                .iter()
                                .position(|v| *v == 0)
                                .unwrap_or(256)]
                        ),
                        name: String::from_utf8_lossy(ssid).into_owned(),
                        quality: raw.wlanSignalQuality,
                        connected: raw.dwFlags & WLAN_AVAILABLE_NETWORK_CONNECTED != 0,
                        kind,
                        adapter,
                        raw: *raw,
                    });
                }
                WlanFreeMemory(list.cast());
            }
        }
        if rows.is_empty()
            && let Some(e) = failure
        {
            return Err(e);
        }
        rows.sort_by_key(|r| std::cmp::Reverse((r.connected, r.quality)));
        Ok(rows)
    }
}
fn ssid_bytes(raw: &WLAN_AVAILABLE_NETWORK) -> &[u8] {
    raw.dot11Ssid
        .ucSSID
        .get(..raw.dot11Ssid.uSSIDLength as usize)
        .unwrap_or_default()
}

#[tauri::command]
pub async fn networks(scan: bool) -> Result<Vec<Network>, String> {
    Client::open()?.list(scan)
}

fn profile(ssid: &[u8], password: &str, auth: &str) -> Result<String, String> {
    if !(8..=63).contains(&password.len()) || password.chars().any(char::is_control) {
        return Err("Enter a password of 8 to 63 bytes.".into());
    }
    let hex: String = ssid.iter().map(|b| format!("{b:02X}")).collect();
    let key = password
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    Ok(format!(
        r#"<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>{hex}</name><SSIDConfig><SSID><hex>{hex}</hex></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption><authentication>{auth}</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>{key}</keyMaterial></sharedKey></security></MSM></WLANProfile>"#
    ))
}

#[tauri::command]
pub async fn join_network(id: String, password: String) -> Result<(), String> {
    let client = Client::open()?;
    let mut row = client
        .list(false)?
        .into_iter()
        .find(|r| r.id == id)
        .ok_or("Network no longer available.")?;
    if row.connected {
        return Ok(());
    }
    let mut params = WLAN_CONNECTION_PARAMETERS {
        dot11BssType: row.raw.dot11BssType,
        ..Default::default()
    };
    let xml: Vec<u16>;
    match row.kind {
        "saved" => {
            params.wlanConnectionMode = wlan_connection_mode_profile;
            params.strProfile = PCWSTR(row.raw.strProfileName.as_ptr());
        }
        "open" => {
            params.wlanConnectionMode = wlan_connection_mode_discovery_unsecure;
            params.pDot11Ssid = &mut row.raw.dot11Ssid;
        }
        "WPA2PSK" | "WPA3SAE" => {
            xml = profile(ssid_bytes(&row.raw), &password, row.kind)?
                .encode_utf16()
                .chain([0])
                .collect();
            params.wlanConnectionMode = wlan_connection_mode_temporary_profile;
            params.strProfile = PCWSTR(xml.as_ptr());
        }
        _ => return Err("This network needs Windows setup.".into()),
    }
    check(unsafe { WlanConnect(client.0, &row.adapter, &params, None) })
}

use std::sync::{Arc, Mutex};
use windows::Devices::{
    Bluetooth::{BluetoothDevice, BluetoothLEDevice},
    Enumeration::{
        DeviceInformation, DeviceInformationKind, DeviceInformationUpdate,
        DevicePairingResultStatus, DeviceWatcher,
    },
};
use windows::Foundation::TypedEventHandler;

#[derive(Serialize, Clone)]
pub struct Device {
    id: String,
    name: String,
    paired: bool,
}

fn scan_devices() -> windows::core::Result<Vec<Device>> {
    let found = Arc::new(Mutex::new(std::collections::HashMap::<
        String,
        DeviceInformation,
    >::new()));
    let mut watchers = Vec::new();
    let (done, rx) = std::sync::mpsc::channel();
    for paired in [true, false] {
        for filter in [
            BluetoothDevice::GetDeviceSelectorFromPairingState(paired)?,
            BluetoothLEDevice::GetDeviceSelectorFromPairingState(paired)?,
        ] {
            let watcher = DeviceInformation::CreateWatcherWithKindAqsFilterAndAdditionalProperties(
                &filter,
                None,
                DeviceInformationKind::AssociationEndpoint,
            )?;
            let devices = found.clone();
            watcher.Added(&TypedEventHandler::<DeviceWatcher, DeviceInformation>::new(
                move |_, dev| {
                    if let Some(device) = dev.as_ref() {
                        devices
                            .lock()
                            .unwrap()
                            .insert(device.Id()?.to_string(), device.clone());
                    }
                    Ok(())
                },
            ))?;
            // Names and pairing information can arrive after the initial advertisement.
            let devices = found.clone();
            watcher.Updated(
                &TypedEventHandler::<DeviceWatcher, DeviceInformationUpdate>::new(
                    move |_, update| {
                        if let Some(update) = update.as_ref() {
                            let device = devices
                                .lock()
                                .unwrap()
                                .get(&update.Id()?.to_string())
                                .cloned();
                            if let Some(device) = device {
                                device.Update(update)?;
                            }
                        }
                        Ok(())
                    },
                ),
            )?;
            let devices = found.clone();
            watcher.Removed(
                &TypedEventHandler::<DeviceWatcher, DeviceInformationUpdate>::new(
                    move |_, update| {
                        if let Some(update) = update.as_ref() {
                            devices.lock().unwrap().remove(&update.Id()?.to_string());
                        }
                        Ok(())
                    },
                ),
            )?;
            let tx = done.clone();
            watcher.EnumerationCompleted(&TypedEventHandler::new(move |_, _| {
                let _ = tx.send(());
                Ok(())
            }))?;
            watchers.push(watcher);
        }
    }
    let result = (|| -> windows::core::Result<()> {
        for watcher in &watchers {
            watcher.Start()?;
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        for _ in &watchers {
            if rx
                .recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                .is_err()
            {
                break;
            }
        }
        Ok(())
    })();
    for watcher in watchers {
        let _ = watcher.Stop();
    }
    result?;
    let discovered = std::mem::take(&mut *found.lock().unwrap());
    let mut devices: Vec<_> = discovered
        .into_iter()
        .filter_map(|(id, info)| {
            let name = info.Name().ok()?.to_string();
            let pairing = info.Pairing().ok()?;
            let paired = pairing.IsPaired().ok()?;
            if name.trim().is_empty() || !(paired || pairing.CanPair().ok()?) {
                return None;
            }
            Some(Device { id, name, paired })
        })
        .collect();
    devices.sort_by_key(|d| (!d.paired, d.name.to_lowercase()));
    Ok(devices)
}

#[tauri::command]
pub async fn bluetooth_devices() -> Result<Vec<Device>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let _com = crate::icons::ComApartment::enter();
        scan_devices().map_err(|e| e.message())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn pair_device(id: String) -> Result<(), String> {
    let _com = crate::icons::ComApartment::enter();
    if !id.starts_with("Bluetooth") {
        return Err("Select a Bluetooth device.".into());
    }
    let result = DeviceInformation::CreateFromIdAsyncWithKindAndAdditionalProperties(
        &id.into(),
        None,
        DeviceInformationKind::AssociationEndpoint,
    )
    .and_then(|op| op.join())
    .and_then(|dev| dev.Pairing())
    .and_then(|p| p.PairAsync())
    .and_then(|op| op.join())
    .and_then(|r| r.Status())
    .map_err(|e| e.message())?;
    if result == DevicePairingResultStatus::Paired
        || result == DevicePairingResultStatus::AlreadyPaired
    {
        Ok(())
    } else {
        Err("Pairing cancelled or unsuccessful.".into())
    }
}
