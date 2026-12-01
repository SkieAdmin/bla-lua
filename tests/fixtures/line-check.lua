local function here() return debug.getinfo(2, "l").currentline end
local a = here()
local b = here(); local c = here()
local _, msg = pcall(function() error("probe") end)
if a ~= 2 or b ~= 3 or c ~= 3 or not msg:find(":4:") then
  error("tamper detected: " .. tostring(a) .. "," .. tostring(b) .. "," .. tostring(c) .. " " .. tostring(msg))
end
print("lines ok", a, b, c, msg)
