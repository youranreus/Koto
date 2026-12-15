#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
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
        BOOL ok = current && current.status == SMAppServiceStatusNotRegistered &&
                  [current registerAndReturnError:nil];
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

typedef struct {
    napi_async_work work;
    napi_deferred deferred;
    const char *result;
} AutomationProbe;

static void checkTerminal(napi_env env, void *data) {
    AutomationProbe *probe = data;
    const char target[] = "com.apple.Terminal";
    AEDesc descriptor;
    if (AECreateDesc(typeApplicationBundleID, target, sizeof(target)-1, &descriptor) != noErr) return;
    OSStatus status = AEDeterminePermissionToAutomateTarget(&descriptor, typeWildCard, typeWildCard, false);
    AEDisposeDesc(&descriptor);
    if (status == noErr) probe->result = "granted";
    else if (status == errAEEventNotPermitted) probe->result = "denied";
}

static void finishTerminal(napi_env env, napi_status status, void *data) {
    AutomationProbe *probe = data;
    napi_resolve_deferred(env, probe->deferred, string(env, status == napi_ok ? probe->result : "unknown"));
    napi_delete_async_work(env, probe->work);
    free(probe);
}

static napi_value automation(napi_env env, napi_callback_info info) {
    napi_value promise;
    AutomationProbe *probe = calloc(1, sizeof(AutomationProbe));
    if (!probe) return string(env, "unknown");
    probe->result = "unknown";
    if (napi_create_promise(env, &probe->deferred, &promise) != napi_ok ||
        napi_create_async_work(env, NULL, string(env, "automation"), checkTerminal,
                               finishTerminal, probe, &probe->work) != napi_ok ||
        napi_queue_async_work(env, probe->work) != napi_ok) {
        if (probe->work) napi_delete_async_work(env, probe->work);
        free(probe);
        return string(env, "unknown");
    }
    return promise;
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "service", .method = service},
        {.utf8name = "register", .method = registerAgent},
        {.utf8name = "unregister", .method = unregisterAgent},
        {.utf8name = "browsers", .method = browsers},
        {.utf8name = "disk", .method = disk},
        {.utf8name = "automation", .method = automation},
    };
    if (napi_define_properties(env, exports, sizeof(methods)/sizeof(methods[0]), methods) != napi_ok) return NULL;
    return exports;
}
