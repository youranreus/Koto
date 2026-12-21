#import <QuartzCore/QuartzCore.h>
#import <AppKit/AppKit.h>
#import <ServiceManagement/ServiceManagement.h>
#include <fcntl.h>
#include <node_api.h>
#include <unistd.h>

static napi_value string(napi_env env, const char *s) {
    napi_value value;
    if (napi_create_string_utf8(env, s, NAPI_AUTO_LENGTH, &value) != napi_ok) return NULL;
    return value;
}

static SMAppService *agent(void) {
    return [SMAppService agentServiceWithPlistName:@"dev.koto.machine.plist"];
}

static napi_value service(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        SMAppService *current = agent();
        if (!current) return string(env, "unknown");
        switch (current.status) {
            case SMAppServiceStatusNotRegistered: return string(env, "notRegistered");
            case SMAppServiceStatusEnabled: return string(env, "enabled");
            case SMAppServiceStatusRequiresApproval: return string(env, "requiresApproval");
            case SMAppServiceStatusNotFound: return string(env, "notFound");
            default: return string(env, "unknown");
        }
    }
}

static napi_value registerAgent(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        SMAppService *current = agent();
        BOOL ok = NO;
        if (current && (current.status == SMAppServiceStatusNotRegistered ||
                        current.status == SMAppServiceStatusNotFound)) {
            NSError *error = nil;
            BOOL registered = [current registerAndReturnError:&error];
            SMAppServiceStatus after = current.status;
            ok = registered ||
                 after == SMAppServiceStatusEnabled ||
                 after == SMAppServiceStatusRequiresApproval;
        }
        napi_value value;
        if (napi_get_boolean(env, ok, &value) != napi_ok) return NULL;
        return value;
    }
}

static napi_value unregisterAgent(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        SMAppService *current = agent();
        BOOL ok = current && current.status == SMAppServiceStatusEnabled &&
                  [current unregisterAndReturnError:nil];
        napi_value value;
        if (napi_get_boolean(env, ok, &value) != napi_ok) return NULL;
        return value;
    }
}

static napi_value browsers(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        NSURL *scheme = [NSURL URLWithString:@"https://example.invalid/"];
        NSMutableOrderedSet<NSString *> *ids = [NSMutableOrderedSet orderedSet];
        for (NSURL *url in [NSWorkspace.sharedWorkspace URLsForApplicationsToOpenURL:scheme]) {
            NSString *identifier = [NSBundle bundleWithURL:url].bundleIdentifier;
            if (identifier.length) [ids addObject:identifier];
        }
        napi_value result;
        if (napi_create_array(env, &result) != napi_ok) return NULL;
        uint32_t index = 0;
        for (NSString *identifier in ids) {
            napi_value idValue = string(env, identifier.UTF8String);
            if (!idValue || napi_set_element(env, result, index++, idValue) != napi_ok) return NULL;
        }
        return result;
    }
}

// Like KotoCore's non-prompting probe, only open and close. Never read any bytes.
static napi_value disk(napi_env env, napi_callback_info info) {
    @autoreleasepool {
        NSString *path = @"Library/Application Support/com.apple.TCC/TCC.db";
        BOOL denied = NO;
        for (NSString *file in @[[NSHomeDirectory() stringByAppendingPathComponent:path],
                                 [@"/" stringByAppendingPathComponent:path]]) {
            int fd = open(file.fileSystemRepresentation, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
            if (fd >= 0) {
                close(fd);
                return string(env, "granted");
            }
            if (errno == EACCES || errno == EPERM) denied = YES;
        }
        return string(env, denied ? "denied" : "unknown");
    }
}

// App-local only. Keep handling quit after the last BrowserWindow closes.
// Dispatch through Node's event loop, never enter V8 directly from AppKit.
static id monitor, resignObserver;
static NSPanel *hud;
static napi_threadsafe_function keys;

static void dispatchKey(napi_env env, napi_value callback, void *context, void *data) {
    if (!env || !callback) return;
    napi_value event = string(env, data), receiver;
    napi_get_undefined(env, &receiver);
    napi_call_function(env, receiver, callback, 1, &event, NULL);
}

static void removeMonitor(void *data) {
    if (monitor) [NSEvent removeMonitor:monitor];
    if (resignObserver) [NSNotificationCenter.defaultCenter removeObserver:resignObserver];
    monitor = resignObserver = nil;
    napi_release_threadsafe_function(keys, napi_tsfn_abort);
}

static napi_value monitorQuit(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value callback, result;
    napi_get_cb_info(env, info, &count, &callback, NULL, NULL);
    if (!count || monitor || napi_create_threadsafe_function(env, callback, NULL,
        string(env, "KotoQuit"), 0, 1, NULL, NULL, NULL, dispatchKey, &keys) != napi_ok) return NULL;
    napi_unref_threadsafe_function(env, keys);
    napi_add_env_cleanup_hook(env, removeMonitor, NULL);
    __block NSInteger pressed = -1;
    resignObserver = [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidResignActiveNotification
        object:nil queue:nil usingBlock:^(NSNotification *notification) {
            pressed = -1;
            napi_call_threadsafe_function(keys, "cancel", napi_tsfn_nonblocking);
        }];
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:
        NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged handler:^NSEvent *(NSEvent *event) {
        NSEventModifierFlags flags = event.modifierFlags &
            (NSEventModifierFlagCommand | NSEventModifierFlagOption | NSEventModifierFlagControl | NSEventModifierFlagShift);
        if (event.type == NSEventTypeFlagsChanged) {
            if (pressed >= 0 && flags != NSEventModifierFlagCommand)
                napi_call_threadsafe_function(keys, "releaseCommand", napi_tsfn_nonblocking);
        } else if (event.type == NSEventTypeKeyUp && pressed == event.keyCode) {
            pressed = -1;
            napi_call_threadsafe_function(keys, "up", napi_tsfn_nonblocking);
            return nil;
        } else if (event.type == NSEventTypeKeyDown) {
            if (event.keyCode == 53 && hud.visible) {
                napi_call_threadsafe_function(keys, "cancel", napi_tsfn_nonblocking);
                return nil;
            }
            if (flags == NSEventModifierFlagCommand && [event.charactersIgnoringModifiers.lowercaseString isEqual:@"q"]) {
                if (!event.isARepeat) {
                    pressed = event.keyCode;
                    napi_call_threadsafe_function(keys, "down", napi_tsfn_nonblocking);
                }
                return nil;
            }
        }
        return event;
    }];
    napi_get_boolean(env, monitor != nil, &result);
    return result;
}

static napi_value showQuit(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value text, result;
    char buffer[1024];
    napi_get_cb_info(env, info, &count, &text, NULL, NULL);
    if (!count || napi_get_value_string_utf8(env, text, buffer, sizeof(buffer), NULL) != napi_ok) return NULL;
    napi_get_undefined(env, &result);
    if (!*buffer) {
        [hud orderOut:nil];
        return result;
    }
    if (!hud) {
        hud = [[NSPanel alloc] initWithContentRect:NSZeroRect
            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
            backing:NSBackingStoreBuffered defer:NO];
        hud.opaque = NO;
        hud.backgroundColor = NSColor.clearColor;
        hud.level = NSFloatingWindowLevel;
        hud.ignoresMouseEvents = YES;
        hud.collectionBehavior = NSWindowCollectionBehaviorMoveToActiveSpace | NSWindowCollectionBehaviorFullScreenAuxiliary;
    }
    NSTextField *label = [NSTextField labelWithString:[NSString stringWithUTF8String:buffer]];
    label.font = [NSFont monospacedDigitSystemFontOfSize:HUD_FONT_SIZE weight:NSFontWeightMedium];
    label.textColor = HUD_TEXT;
    label.alignment = NSTextAlignmentCenter;
    label.maximumNumberOfLines = 2;
    label.lineBreakMode = NSLineBreakByWordWrapping;
    NSSize textSize = [label.stringValue sizeWithAttributes:@{ NSFontAttributeName:label.font }];
    [label setFrameSize:NSMakeSize(ceil(textSize.width)+HUD_LABEL_X, ceil(textSize.height)+HUD_LABEL_Y)];
    NSSize size = NSMakeSize(label.frame.size.width + 2 * HUD_INSET_X, label.frame.size.height + 2 * HUD_INSET_Y);
    NSRect area = (NSApp.keyWindow.screen ?: NSScreen.mainScreen).visibleFrame;
    [hud setFrame:NSMakeRect(NSMidX(area)-size.width/2, NSMidY(area)-size.height/2, size.width, size.height) display:NO];
    NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, size.width, size.height)];
    view.wantsLayer = YES;
    view.layer.cornerRadius = HUD_RADIUS;
    view.layer.backgroundColor = HUD_BACKGROUND.CGColor;
    [label setFrameOrigin:NSMakePoint(HUD_INSET_X, HUD_INSET_Y)];
    [view addSubview:label];
    hud.contentView = view;
    [hud orderFrontRegardless];
    return result;
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "monitorQuit", .method = monitorQuit},
        {.utf8name = "showQuit", .method = showQuit},
        {.utf8name = "service", .method = service},
        {.utf8name = "register", .method = registerAgent},
        {.utf8name = "unregister", .method = unregisterAgent},
        {.utf8name = "browsers", .method = browsers},
        {.utf8name = "disk", .method = disk},
    };
    if (napi_define_properties(env, exports, sizeof(methods)/sizeof(methods[0]), methods) != napi_ok) return NULL;
    return exports;
}
