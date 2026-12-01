local function fib(n) if n < 2 then return n end return fib(n - 1) + fib(n - 2) end
local t = {}
for i = 1, 10 do t[#t + 1] = fib(i) end
print(table.concat(t, ","));
local greet = function(name) return "hi " .. name end
print(greet("lua"))
local s = [[
long
string]]
print(#s, s)
do local x = 5; print(x * 2) end
local ok, err = pcall(function() error("boom") end)
print(ok, err)
local obj = setmetatable({}, { __index = function(_, k) return k .. "?" end })
print(obj.missing)
return 42
