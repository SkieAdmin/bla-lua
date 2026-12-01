local s = [[
alpha
beta]]
print(#s, s)
local function here() return debug.getinfo(2, "l").currentline end
local x = here(); print("x line", x)
-- a comment
--[[ a long
comment ]]
local y = here(); print("y line", y)
