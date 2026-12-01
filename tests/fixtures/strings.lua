local function show(s) local t = {} for i = 1, #s do t[#t + 1] = string.byte(s, i) end print(#s, table.concat(t, " ")) end
show("\65\066\0067\255\0")
show('single \'quoted\' and "double"')
show("tab\tnew\nline\\slash")
show("a\
b")
show([==[ has ]] and ]=] inside ]==])
show([[
first newline skipped]])
show([[no newline skipped]])
show("--[[ not a comment ]]")
show("")
show([[]])
local long = [[
line one
line two
]]
show(long)
local probe = debug.getinfo(1, "l").currentline
print("probe line", probe)
