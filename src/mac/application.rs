use cef::{
    application_mac::{CefAppProtocol, CrAppControlProtocol, CrAppProtocol},
    library_loader::LibraryLoader,
};
use objc2::{
    ClassType, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, extern_methods, msg_send,
    rc::Retained,
    runtime::{AnyObject, Bool, NSObjectProtocol, Sel},
    sel,
};
use objc2_app_kit::{NSApp, NSApplication, NSEvent, NSEventModifierFlags, NSMenu, NSMenuItem};
use objc2_foundation::NSString;
use std::cell::Cell;

const FRAMEWORK: &str = "Chromium Embedded Framework.framework/Chromium Embedded Framework";

#[derive(Default)]
pub struct KuteApplicationIvars {
    handling_send_event: Cell<Bool>,
}

define_class!(
    #[unsafe(super(NSApplication))]
    #[ivars = KuteApplicationIvars]
    pub struct KuteApplication;

    impl KuteApplication {
        #[unsafe(method(sendEvent:))]
        unsafe fn send_event(&self, event: &NSEvent) {
            let was_sending_event = self.is_handling_send_event();
            if !was_sending_event {
                self.set_handling_send_event(true);
            }

            let _: () = unsafe { msg_send![super(self), sendEvent: event] };

            if !was_sending_event {
                self.set_handling_send_event(false);
            }
        }

        #[unsafe(method(terminate:))]
        unsafe fn terminate(&self, _sender: Option<&AnyObject>) {
            crate::window::close_all();
        }
    }

    unsafe impl CrAppControlProtocol for KuteApplication {
        #[unsafe(method(setHandlingSendEvent:))]
        unsafe fn _set_handling_send_event(&self, handling_send_event: Bool) {
            self.ivars().handling_send_event.set(handling_send_event);
        }
    }

    unsafe impl CrAppProtocol for KuteApplication {
        #[unsafe(method(isHandlingSendEvent))]
        unsafe fn _is_handling_send_event(&self) -> Bool {
            self.ivars().handling_send_event.get()
        }
    }

    unsafe impl CefAppProtocol for KuteApplication {}
);

impl KuteApplication {
    extern_methods! {
        #[unsafe(method(sharedApplication))]
        fn shared_application() -> Retained<Self>;

        #[unsafe(method(setHandlingSendEvent:))]
        fn set_handling_send_event(&self, handling_send_event: bool);

        #[unsafe(method(isHandlingSendEvent))]
        fn is_handling_send_event(&self) -> bool;
    }
}

pub fn load_framework() -> LibraryLoader {
    let exe = std::env::current_exe().expect("no path of the running executable");
    let macos_dir = exe.parent().expect("executable without a folder");
    let helper = !macos_dir.join("../Frameworks").join(FRAMEWORK).exists();
    let relative = if helper { "../../.." } else { "../Frameworks" };
    if !macos_dir.join(relative).join(FRAMEWORK).exists() {
        eprintln!("Chromium Embedded Framework not found, Kute has to run from inside Kute.app");
        std::process::exit(1);
    }
    let loader = LibraryLoader::new(&exe, helper);
    if !loader.load() {
        eprintln!("Chromium Embedded Framework failed to load");
        std::process::exit(1);
    }
    loader
}

pub fn install() {
    let mtm = MainThreadMarker::new().expect("not on the main thread");
    let _ = KuteApplication::shared_application();
    assert!(NSApp(mtm).isKindOfClass(KuteApplication::class()));
}

fn item(mtm: MainThreadMarker, title: &str, action: Option<Sel>, key: &str) -> Retained<NSMenuItem> {
    unsafe { NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &NSString::from_str(title), action, &NSString::from_str(key)) }
}

fn submenu(mtm: MainThreadMarker, bar: &NSMenu, title: &str) -> Retained<NSMenu> {
    let holder = item(mtm, title, None, "");
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &NSString::from_str(title));
    holder.setSubmenu(Some(&menu));
    bar.addItem(&holder);
    menu
}

pub fn install_menu() {
    let mtm = MainThreadMarker::new().expect("not on the main thread");
    let bar = NSMenu::new(mtm);

    let app_menu = submenu(mtm, &bar, "Kute");
    app_menu.addItem(&item(mtm, "Hide Kute", Some(sel!(hide:)), "h"));
    let hide_others = item(mtm, "Hide Others", Some(sel!(hideOtherApplications:)), "h");
    hide_others.setKeyEquivalentModifierMask(NSEventModifierFlags::Command | NSEventModifierFlags::Option);
    app_menu.addItem(&hide_others);
    app_menu.addItem(&item(mtm, "Show All", Some(sel!(unhideAllApplications:)), ""));
    app_menu.addItem(&NSMenuItem::separatorItem(mtm));
    app_menu.addItem(&item(mtm, "Quit Kute", Some(sel!(terminate:)), "q"));

    let edit_menu = submenu(mtm, &bar, "Edit");
    edit_menu.addItem(&item(mtm, "Undo", Some(sel!(undo:)), "z"));
    edit_menu.addItem(&item(mtm, "Redo", Some(sel!(redo:)), "Z"));
    edit_menu.addItem(&NSMenuItem::separatorItem(mtm));
    edit_menu.addItem(&item(mtm, "Cut", Some(sel!(cut:)), "x"));
    edit_menu.addItem(&item(mtm, "Copy", Some(sel!(copy:)), "c"));
    edit_menu.addItem(&item(mtm, "Paste", Some(sel!(paste:)), "v"));
    edit_menu.addItem(&item(mtm, "Select All", Some(sel!(selectAll:)), "a"));

    let view_menu = submenu(mtm, &bar, "View");
    let fullscreen = item(mtm, "Toggle Full Screen", Some(sel!(toggleFullScreen:)), "f");
    fullscreen.setKeyEquivalentModifierMask(NSEventModifierFlags::Command | NSEventModifierFlags::Control);
    view_menu.addItem(&fullscreen);

    let window_menu = submenu(mtm, &bar, "Window");
    window_menu.addItem(&item(mtm, "Minimize", Some(sel!(performMiniaturize:)), "m"));
    window_menu.addItem(&item(mtm, "Zoom", Some(sel!(performZoom:)), ""));

    let app = NSApp(mtm);
    app.setMainMenu(Some(&bar));
    app.setWindowsMenu(Some(&window_menu));
}
