const loaders: Record<string, () => Promise<unknown>> = {
    accountEndMessage: () => import("./modules/account/accountEndMessage"),
    accountManager: () => import("./modules/account/accountManager"),
    betterChat: () => import("./modules/chat/betterChat"),
    chatLogs: () => import("./modules/chat/chatLogs"),
    clanColors: () => import("./modules/players/clanColors"),
    customCss: () => import("./modules/styles/customCss"),
    customSky: () => import("./modules/rendering/customSky"),
    fontMetrics: () => import("./modules/styles/fontMetrics"),
    gameFpsLimit: () => import("./modules/rendering/gameFpsLimit"),
    hotkeys: () => import("./modules/input/hotkeys"),
    hpEnemyCounter: () => import("./modules/overlays/hpEnemyCounter"),
    hsSound: () => import("./modules/hsSound"),
    keystrokes: () => import("./modules/overlays/keystrokes"),
    kuteCss: () => import("./modules/styles/kuteCss"),
    matchmaker: () => import("./modules/matchmaker/index"),
    menuTimer: () => import("./modules/menuTimer"),
    motionBlur: () => import("./modules/rendering/motionBlur"),
    nukeCounter: () => import("./modules/overlays/nukeCounter"),
    otherGamesHeader: () => import("./modules/otherGames"),
    rampBoost: () => import("./modules/input/rampBoost"),
    rankedAlert: () => import("./modules/ranked/rankedAlert"),
    realPing: () => import("./modules/ping/realPing"),
    showPing: () => import("./modules/ping/showPing"),
    spotifyOverlay: () => import("./modules/overlays/spotifyOverlay"),
};

export function loadSettingModule(id: string): void{
    loaders[id]?.().catch(() => {});
}
