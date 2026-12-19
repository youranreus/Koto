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

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        {.utf8name = "service", .method = service},
        {.utf8name = "register", .method = registerAgent},
        {.utf8name = "unregister", .method = unregisterAgent},
        {.utf8name = "browsers", .method = browsers},
        {.utf8name = "disk", .method = disk},
    };
    if (napi_define_properties(env, exports, sizeof(methods)/sizeof(methods[0]), methods) != napi_ok) return NULL;
    return exports;
}
