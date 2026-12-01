local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local RewardEvent = ReplicatedStorage:WaitForChild("RewardEvent")

local function onPlayerAdded(player)
	local leaderstats = Instance.new("Folder")
	leaderstats.Name = "leaderstats"
	leaderstats.Parent = player

	local coins = Instance.new("IntValue")
	coins.Name = "Coins"
	coins.Parent = leaderstats
end

RewardEvent.OnServerEvent:Connect(function(player, amount)
	if typeof(amount) == "number" and amount > 0 and amount <= 10 then
		player.leaderstats.Coins.Value += amount
	end
end)

Players.PlayerAdded:Connect(onPlayerAdded)
