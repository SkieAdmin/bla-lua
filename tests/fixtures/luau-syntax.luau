--!strict
--!optimize 2
type Point = { x: number, y: number }
export type Pair<T> = { first: T, second: T }
local function add(a: Point, b: Point): Point
	return { x = a.x + b.x, y = a.y + b.y }
end
local count = 0
count += 1
count ..= ""
local label = if count > 0 then "pos" elseif count < 0 then "neg" else "zero"
local nested = if count > 0 then if count > 10 then "big" else "small" else "none"
local msg = `count={count} label={label} nested={ {1, 2}[1] } {`inner {nested}`}`
for i = 1, 3 do
	if i == 2 then continue end
	print(i)
end
local t = { 1, 2, 3 }
local cast = (t :: any) :: { number }
print(msg, add({ x = 1, y = 2 }, { x = 3, y = 4 }).x, #cast);
local f = function(x: number): number return x * 2 end;
print(f(21))
