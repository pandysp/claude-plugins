-- Codex, 2026-12-12 21:48 UTC
-- Codex, 2026-12-12 22:50 UTC | Native-only delivery, inherited styles and actual bounds
-- Run the sender's Lua against an isolated desktop. No GUI, notification or file is opened.
local run = assert(loadfile(arg[1] or "skills/hammerspoon-alert/scripts/banner.lua"))
local path = os.getenv("HOME") .. "/Downloads/sample.mp4"
local callbacks, center, visible = {}, {}, {}
local opened, count, serial, inode = 0, 0, 0, 42
local locked, fail, answer = false, false
local screen = {fullFrame=function() return {x=-1120, y=40, w=1120, h=768} end}
local function timer(seconds, fn)
    local t = {seconds=seconds, live=true, fire=fn}
    function t:running() return self.live end
    function t:stop() self.live=false end
    return t
end
local function newNote(tag, attr)
    assert(attr.alwaysPresent == false and attr.informativeText == "Ready")
    local n = {action=0, attr=attr}
    function n:getFunctionTag() return tag end
    function n:send()
        if fail then error("Delivery failed") end
        count = count + 1
        return self
    end
    function n:withdraw() self.withdrawn=true end
    function n:activationType() return self.action end
    function n:delivered() return false end
    function n:presented() return false end
    function n:title() return attr.title end
    function n:informativeText() return attr.informativeText end
    return n
end
hs = {
    host={uuid=function() serial=serial+1; return tostring(serial) end},
    json={encode=function(v) answer=v; return "result" end},
    screen={mainScreen=function() return screen end},
    caffeinate={sessionProperties=function() return {CGSSessionScreenIsLocked=locked} end},
    fs={attributes=function(p) if p==path then return {mode="file",dev=5,ino=inode} end end},
    open=function(p) assert(p==path); opened=opened+1; return true end,
    timer={doAfter=timer},
    drawing={getTextDrawingSize=function(text) return {w=#text * 10} end},
    notify={
        activationTypes={contentsClicked=1, actionButtonClicked=2}, new=newNote,
        deliveredNotifications=function() return center end,
        register=function(tag, callback) callbacks[tag]=callback end,
        unregister=function(tag) callbacks[tag]=nil end,
    },
    alert={_visibleAlerts=visible, show=function(msg, style, monitor, duration)
        assert(style.atScreenEdge==2 and style.padding==13 and style.radius==14)
        assert(style.fadeInDuration==0.12 and style.fadeOutDuration==0.30)
        assert(style.strokeColor.green==0.96 and monitor==screen and duration==9)
        local id = "visible" .. tostring(#visible+1)
        table.insert(visible, {UUID=id, frame={x=-760,y=762,w=400,h=46}, drawings={1,2}, timer=timer(duration)})
        return id
    end},
}
local function request(values)
    opts = values
    answer = nil
    assert(run()=="ALERT_RECEIPT result")
    return answer
end
local function send()
    return request({message="Ready", title="Export", file="~/Downloads/sample.mp4",
                    seconds=9, action="Play", check=false})
end

local check = request({message="Ready",file="~/Downloads/sample.mp4",title="Export",check=true})
assert(check.preflight and check.file_checked and not check.banner_active)
assert(request({message="Ready",file="~/missing"}).error)
assert(request({message=string.rep("x",115)}).error)
assert(count==0 and #visible==0 and not next(callbacks))
local quiet = request({message="Ready",seconds=9})
assert(quiet.banner_active and quiet.centered and quiet.bottom and count==0)

-- The previous entry has identical words, but cannot confirm the new delivery.
local first, second = send(), send()
local one, two = _G[first.tag], _G[second.tag]
assert(count==2 and one.note.attr.actionButtonTitle=="Play")
center[1] = one.note
assert(not request({status=second.tag}).in_center)
center[2] = two.note
assert(request({status=second.tag}).in_center and count==2)
two.note.action = 2
callbacks[second.tag](two.note)
assert(opened==1 and not callbacks[second.tag] and not _G[second.tag] and not two.expiry.live)

-- An early click still produces a receipt, then releases the action and timer.
one.note.action = 1
callbacks[first.tag](one.note)
assert(opened==2 and not callbacks[first.tag] and request({status=first.tag}).activated)
assert(not _G[first.tag] and not one.expiry.live)

-- A newly created file at the same path must not be opened.
local replaced = send().tag
local state = _G[replaced]
center[1] = state.note
assert(request({status=replaced}).in_center)
inode = 43
state.note.action = 1
local ok, err = pcall(callbacks[replaced], state.note)
assert(not ok and tostring(err):find("replaced") and opened==2 and not callbacks[replaced])

-- A sleeping Mac may dispatch the click before the timer catches up.
local now = os.time
local late = send().tag
local delayed = _G[late]
center[1] = delayed.note
assert(request({status=late}).in_center)
os.time = function() return now() + 3601 end
delayed.note.action = 2
callbacks[late](delayed.note)
assert(opened==2 and not callbacks[late] and not _G[late])
os.time = now

local before = #visible
locked = true
assert(request({message="Ready"}).error)
local hidden = send()
assert(hidden.locked and not hidden.banner_active and #visible==before)
local pending = _G[hidden.tag]
assert(pending.expiry.seconds==3600)
pending.expiry.fire()
assert(pending.note.withdrawn and not _G[hidden.tag] and not next(callbacks))
fail = true
assert(send().error and not next(callbacks) and not _G["hs_alert_"..serial])
assert(opened==2)

-- A locked Mac never needs a drawing surface, even for long messages.
fail = false
local oldScreen, oldAlert, oldDrawing = hs.screen, hs.alert, hs.drawing
hs.screen, hs.alert, hs.drawing = nil, nil, nil
local native = {message=string.rep("x",115), detail="Ready", title="Export", check=true}
local sent = count
local trial = request(native)
assert(trial.preflight and trial.locked and not trial.banner_active and count==sent)
native.check=false
local receipt = request(native)
assert(receipt.locked and receipt.tag and not receipt.banner_active and count==sent+1)
_G[receipt.tag].expiry.fire()
assert(not next(callbacks))
assert(request({message="Ready", title="Export", file="~/missing"}).error and count==sent+1)
hs.screen, hs.alert, hs.drawing = oldScreen, oldAlert, oldDrawing
locked=false

-- hs.alert merges defaultStyle shallowly. The per-call style must own
-- its font and color, and a bad frame must never count as a visible hit.
local draw = hs.alert.show
local default = {color={white=0.8}}
local clipped, closed = false, nil
hs.alert.show = function(msg, style, monitor, duration)
    local text = style.textStyle or default
    assert(text~=default and text.font.name==".AppleSystemUIFont" and text.font.size==16)
    assert(text.color.white==1 and text.color.alpha==1)
    local id = draw(msg,style,monitor,duration)
    if clipped then visible[#visible].frame={x=-1160,y=762,w=1200,h=46} end
    return id
end
hs.alert.closeSpecific = function(id)
    assert(id==visible[#visible].UUID)
    closed=id
end
assert(request({message="Ready",seconds=9}).banner_active)
assert(not closed and not default.font)
clipped=true
local overflow = request({message="Ready",seconds=9})
assert(not overflow.error and not overflow.banner_active and overflow.frame_fits==false and closed)
print("Passed desktop checks for fit, geometry, clicks, delivery identity, locked screens, replacement, expiry and failed delivery.")
