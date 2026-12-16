#import <Cocoa/Cocoa.h>
#import <Carbon/Carbon.h>

// Fixture-only application: accept macOS URL events without launching the user's Obsidian.
@interface CompanionSmokeLauncher : NSObject <NSApplicationDelegate>
@end

@implementation CompanionSmokeLauncher
- (void)recordURL:(NSString *)url {
    if (![url hasPrefix:@"obsidian://open?"]) return;
    NSString *path = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CompanionSmokeRecord"];
    NSData *record = [NSJSONSerialization dataWithJSONObject:@{@"uri": url} options:0 error:nil];
    [record writeToFile:path options:NSDataWritingAtomic error:nil];
    [NSApp terminate:nil];
}
- (void)applicationWillFinishLaunching:(NSNotification *)notification {
    [[NSAppleEventManager sharedAppleEventManager] setEventHandler:self
        andSelector:@selector(handleURL:reply:) forEventClass:kInternetEventClass andEventID:kAEGetURL];
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    for (NSString *argument in [[NSProcessInfo processInfo] arguments]) [self recordURL:argument];
    [NSTimer scheduledTimerWithTimeInterval:15 target:NSApp selector:@selector(terminate:) userInfo:nil repeats:NO];
}
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    for (NSURL *url in urls) [self recordURL:[url absoluteString]];
}
- (void)handleURL:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    [self recordURL:[[event paramDescriptorForKeyword:keyDirectObject] stringValue]];
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *application = [NSApplication sharedApplication];
        CompanionSmokeLauncher *delegate = [[CompanionSmokeLauncher alloc] init];
        [application setDelegate:delegate];
        [application setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [application run];
    }
    return 0;
}
