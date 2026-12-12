-- Codex, 2026-12-12 21:45 UTC
-- Codex, 2026-12-12 22:51 UTC | Keep native delivery independent of the display.
-- The Python helper provides opts as decoded JSON. Nothing is added to init.lua.
local font = {name=".AppleSystemUIFont", size=16}
local style = {
    atScreenEdge = 2, strokeWidth = 1, padding = 13, radius = 14,
    strokeColor = {red=0.36, green=0.96, blue=0.79, alpha=0.7},
    fillColor = {red=0.031, green=0.075, blue=0.11, alpha=0.94},
    -- hs.alert shallow-copies defaultStyle and fills missing fields in textStyle.
    textStyle = {font=font, color={white=1, alpha=1}},
    fadeInDuration = 0.12, fadeOutDuration = 0.30,
}

local function status(tag)
    assert(tag:match("^hs_alert_[%w%-]+$"), "Invalid notification identifier")
    local state = assert(_G[tag], "Notification state lost. Do not send a duplicate.")
    local n = state.note
    local result = {
        delivered = n:delivered(), presented = n:presented(),
        activated = state.activated or n:activationType() ~= 0, in_center = false,
    }
    for _, entry in ipairs(hs.notify.deliveredNotifications()) do
        if entry:getFunctionTag() == tag then result.in_center = true end
    end
    if result.delivered or result.activated or result.in_center then
        state.checked = true
        if state.activated then state.expiry:stop(); _G[tag] = nil end
    end
    return result
end

local function fileAction(path)
    path = path:gsub("^~/", function() return os.getenv("HOME") .. "/" end)
    local original = hs.fs.attributes(path)
    assert(original and original.mode == "file" and original.dev and original.ino,
           "Requested file unavailable on the target Mac")
    return function()
        local current = hs.fs.attributes(path)
        assert(current and current.mode == "file" and current.dev == original.dev and current.ino == original.ino,
               "The file has moved or been replaced")
        assert(hs.open(path), "Could not open the requested file")
    end
end

local function notify(open)
    local tag = "hs_alert_" .. hs.host.uuid()
    local attr = {
        title = opts.title, subTitle = opts.subtitle or "", informativeText = opts.detail or opts.message,
        alwaysPresent = false, autoWithdraw = true, withdrawAfter = 0,
    }
    if opts.sound then attr.soundName = hs.notify.defaultNotificationSound end
    if open then attr.hasActionButton, attr.actionButtonTitle = true, opts.action or "Open" end
    local lifetime = 3600
    local deadline = os.time() + lifetime
    local state = {note=hs.notify.new(tag, attr)}
    local function clear()
        hs.notify.unregister(tag)
        _G[tag] = nil
    end
    local function activate(n)
        local action = n:activationType()
        state.activated = true
        hs.notify.unregister(tag)
        -- A fast click may come before the sender asks for its receipt.
        if state.checked then state.expiry:stop(); _G[tag] = nil end
        if os.time() >= deadline then return end
        local types = hs.notify.activationTypes
        if open and (action == types.contentsClicked or action == types.actionButtonClicked) then open() end
    end
    -- A dismissal need not invoke the callback. The separate deadline also covers sleep.
    state.expiry = hs.timer.doAfter(lifetime, function()
        clear()
        state.note:withdraw()
    end)
    _G[tag] = state
    hs.notify.register(tag, activate)
    local ok, err = pcall(function() state.note:send() end)
    if not ok then
        state.expiry:stop()
        clear()
        error(err)
    end
    return tag
end

local function show()
    if opts.status then return status(opts.status) end
    local session = assert(hs.caffeinate.sessionProperties(), "No desktop session")
    local info = {
        preflight = opts.check, locked = session.CGSSessionScreenIsLocked or false,
        native = opts.title ~= nil, file_checked = opts.file ~= nil, banner_active = false,
    }
    local screen, frame
    if info.locked then
        assert(info.native, "Screen locked. No banner sent.")
    else
        screen = assert(hs.screen.mainScreen(), "No active screen")
        frame = screen:fullFrame()
        local size = hs.drawing.getTextDrawingSize(opts.message, {font=font.name, size=font.size})
        info.banner_width = math.ceil(size.w) + 2 * style.padding + style.strokeWidth
        assert(info.banner_width <= frame.w - 24, "Banner too wide. Shorten it or move details to --detail.")
        assert(type(hs.alert._visibleAlerts) == "table", "This Hammerspoon version cannot verify a banner")
    end
    if info.native then
        assert(type(hs.notify.new) == "function" and type(hs.notify.deliveredNotifications) == "function",
               "Notification Center is unavailable")
    end
    local open = opts.file and fileAction(opts.file)
    if opts.check then return info end

    if not info.locked then
        local id = hs.alert.show(opts.message, style, screen, opts.seconds)
        -- hs.alert exposes geometry in its live alert list, keyed by the UUID returned by show().
        for _, entry in ipairs(hs.alert._visibleAlerts) do
            if entry.UUID == id then
                local box = entry.frame
                info.bottom = math.abs(box.y + box.h - frame.y - frame.h) < 1
                info.centered = math.abs(box.x + box.w/2 - frame.x - frame.w/2) < 1
                info.frame_fits = box.x >= frame.x and box.y >= frame.y
                    and box.x + box.w <= frame.x + frame.w and box.y + box.h <= frame.y + frame.h
                if not info.frame_fits then hs.alert.closeSpecific(id, 0) end
                info.banner_active = info.frame_fits and info.bottom and info.centered
                    and #entry.drawings == 2 and entry.timer:running()
                break
            end
        end
    end
    if info.native then
        local ok, tag = pcall(notify, open)
        assert(ok, "Native notification failed. Banner active = " .. tostring(info.banner_active) .. ". " .. tostring(tag))
        info.tag = tag
    end
    return info
end

local ok, result = pcall(show)
return "ALERT_RECEIPT " .. hs.json.encode(ok and result or {error=tostring(result)})
