--[[
	LinkGui.client.lua

	Builds the in-game "Account Link" panel. This LocalScript only talks to the
	server through three RemoteFunctions (RequestCode, SubmitCode and
	GetBanStatus). It contains no secrets and never sends a UserId: the server
	uses the Player object.

	The panel has two ways to link:
	  1. "I have a code from Discord": run /link in Discord, then enter the code here.
	  2. "Get code": create a code here, then run /verify CODE in Discord.

	If the game server says this account is banned, the panel opens on its own
	and shows a Ban appeal section. The client only asks the server through the
	GetBanStatus RemoteFunction; it has no secret and no ban list.
]]

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local player = Players.LocalPlayer
local playerGui = player:WaitForChild("PlayerGui")

local remotes = ReplicatedStorage:WaitForChild("LinkRemotes")
local requestCodeRemote = remotes:WaitForChild("RequestCode")
local submitCodeRemote = remotes:WaitForChild("SubmitCode")
local getBanStatusRemote = remotes:WaitForChild("GetBanStatus", 10)
local banBox
local banText

local COLORS = {
	panel = Color3.fromRGB(30, 32, 40),
	panelLight = Color3.fromRGB(46, 49, 62),
	accent = Color3.fromRGB(88, 101, 242),
	accentHover = Color3.fromRGB(71, 82, 196),
	success = Color3.fromRGB(87, 242, 135),
	error = Color3.fromRGB(237, 66, 69),
	muted = Color3.fromRGB(148, 155, 170),
	text = Color3.fromRGB(240, 242, 245),
}

local SUCCESS = "success"
local ERROR = "error"
local INFO = "info"

-- Do not create the GUI twice if the script runs again after a respawn.
local existingGui = playerGui:FindFirstChild("AccountLinkGui")
if existingGui then
	existingGui:Destroy()
end

-- ============================================================================
-- Build the interface
-- ============================================================================

local screenGui = Instance.new("ScreenGui")
screenGui.Name = "AccountLinkGui"
screenGui.ResetOnSpawn = false
screenGui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
screenGui.DisplayOrder = 10

local function addCorner(parent, radius)
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, radius or 8)
	corner.Parent = parent
	return corner
end

local function addListLayout(parent, padding)
	local layout = Instance.new("UIListLayout")
	layout.FillDirection = Enum.FillDirection.Vertical
	layout.SortOrder = Enum.SortOrder.LayoutOrder
	layout.HorizontalAlignment = Enum.HorizontalAlignment.Left
	layout.Padding = UDim.new(0, padding or 10)
	layout.Parent = parent
	return layout
end

local function styleButton(button, text, background)
	button.Text = text
	button.BackgroundColor3 = background
	button.TextColor3 = COLORS.text
	button.BorderSizePixel = 0
	button.Font = Enum.Font.GothamBold
	button.TextSize = 15
	button.AutoButtonColor = true
	button.Active = true
	button.Selectable = true
	addCorner(button, 8)
end

-- Floating button that opens and closes the panel.
local toggleButton = Instance.new("TextButton")
toggleButton.Name = "ToggleButton"
toggleButton.AnchorPoint = Vector2.new(1, 0)
toggleButton.Position = UDim2.new(1, -16, 0, 16)
toggleButton.Size = UDim2.new(0, 150, 0, 40)
toggleButton.LayoutOrder = 1
styleButton(toggleButton, "Account Link", COLORS.accent)
toggleButton.ZIndex = 2
toggleButton.Parent = screenGui

local panel = Instance.new("Frame")
panel.Name = "Panel"
panel.AnchorPoint = Vector2.new(0.5, 0.5)
panel.Position = UDim2.new(0.5, 0, 0.5, 0)
panel.Size = UDim2.new(0, 420, 0, 0)
panel.AutomaticSize = Enum.AutomaticSize.Y
panel.BackgroundColor3 = COLORS.panel
panel.BorderSizePixel = 0
panel.Visible = false
panel.ZIndex = 3
panel.Parent = screenGui
addCorner(panel, 14)

local panelStroke = Instance.new("UIStroke")
panelStroke.Color = COLORS.panelLight
panelStroke.Thickness = 1
panelStroke.Parent = panel

local panelPadding = Instance.new("UIPadding")
panelPadding.PaddingTop = UDim.new(0, 18)
panelPadding.PaddingBottom = UDim.new(0, 18)
panelPadding.PaddingLeft = UDim.new(0, 20)
panelPadding.PaddingRight = UDim.new(0, 20)
panelPadding.Parent = panel

addListLayout(panel, 10)

-- Scale the panel down on small screens so it always fits.
local panelScale = Instance.new("UIScale")
panelScale.Parent = panel

local function updatePanelScale()
	local camera = workspace.CurrentCamera
	if not camera then
		return
	end
	local viewport = camera.ViewportSize
	local scale = math.min(viewport.X / 500, viewport.Y / 560, 1)
	panelScale.Scale = math.clamp(scale, 0.55, 1)
end

updatePanelScale()
local initialCamera = workspace.CurrentCamera
if initialCamera then
	initialCamera:GetPropertyChangedSignal("ViewportSize"):Connect(updatePanelScale)
end

-- Header row: title + close button.
local header = Instance.new("Frame")
header.Name = "Header"
header.LayoutOrder = 1
header.Size = UDim2.new(1, 0, 0, 30)
header.BackgroundTransparency = 1
header.Parent = panel

local titleLabel = Instance.new("TextLabel")
titleLabel.Name = "Title"
titleLabel.Size = UDim2.new(1, -36, 1, 0)
titleLabel.BackgroundTransparency = 1
titleLabel.Text = "Account Link"
titleLabel.Font = Enum.Font.GothamBold
titleLabel.TextSize = 22
titleLabel.TextColor3 = COLORS.text
titleLabel.TextXAlignment = Enum.TextXAlignment.Left
titleLabel.Parent = header

local closeButton = Instance.new("TextButton")
closeButton.Name = "CloseButton"
closeButton.AnchorPoint = Vector2.new(1, 0)
closeButton.Position = UDim2.new(1, 0, 0, 0)
closeButton.Size = UDim2.new(0, 30, 0, 30)
closeButton.BackgroundColor3 = COLORS.panelLight
closeButton.Text = "X"
closeButton.TextColor3 = COLORS.muted
closeButton.Font = Enum.Font.GothamBold
closeButton.TextSize = 14
closeButton.BorderSizePixel = 0
closeButton.AutoButtonColor = true
addCorner(closeButton, 6)
closeButton.Parent = header

local subtitleLabel = Instance.new("TextLabel")
subtitleLabel.Name = "Subtitle"
subtitleLabel.LayoutOrder = 2
subtitleLabel.Size = UDim2.new(1, 0, 0, 0)
subtitleLabel.AutomaticSize = Enum.AutomaticSize.Y
subtitleLabel.BackgroundTransparency = 1
subtitleLabel.Text = "Link your Roblox account to Discord. You never enter a password."
subtitleLabel.Font = Enum.Font.Gotham
subtitleLabel.TextSize = 14
subtitleLabel.TextColor3 = COLORS.muted
subtitleLabel.TextWrapped = true
subtitleLabel.TextXAlignment = Enum.TextXAlignment.Left
subtitleLabel.Parent = panel

local function addDivider(layoutOrder)
	local divider = Instance.new("Frame")
	divider.Name = "Divider"
	divider.LayoutOrder = layoutOrder
	divider.Size = UDim2.new(1, 0, 0, 1)
	divider.BackgroundColor3 = COLORS.panelLight
	divider.BorderSizePixel = 0
	divider.Parent = panel
	return divider
end

local function addSectionLabel(text, layoutOrder)
	local label = Instance.new("TextLabel")
	label.Name = "SectionLabel"
	label.LayoutOrder = layoutOrder
	label.Size = UDim2.new(1, 0, 0, 20)
	label.BackgroundTransparency = 1
	label.Text = text
	label.Font = Enum.Font.GothamBold
	label.TextSize = 15
	label.TextColor3 = COLORS.text
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.Parent = panel
	return label
end

local function addHint(text, layoutOrder)
	local hint = Instance.new("TextLabel")
	hint.Name = "Hint"
	hint.LayoutOrder = layoutOrder
	hint.Size = UDim2.new(1, 0, 0, 0)
	hint.AutomaticSize = Enum.AutomaticSize.Y
	hint.BackgroundTransparency = 1
	hint.Text = text
	hint.Font = Enum.Font.Gotham
	hint.TextSize = 12
	hint.TextColor3 = COLORS.muted
	hint.TextWrapped = true
	hint.TextXAlignment = Enum.TextXAlignment.Left
	hint.Parent = panel
	return hint
end

-- ----------------------------------------------------------------------------
-- Ban appeal option: only shown when the game server finds an active ban
-- ----------------------------------------------------------------------------

banBox = Instance.new("Frame")
banBox.Name = "BanBox"
banBox.LayoutOrder = 3
banBox.Size = UDim2.new(1, 0, 0, 0)
banBox.AutomaticSize = Enum.AutomaticSize.Y
banBox.BackgroundColor3 = Color3.fromRGB(68, 32, 36)
banBox.BorderSizePixel = 0
banBox.Visible = false
banBox.Parent = panel
addCorner(banBox, 8)

local banPadding = Instance.new("UIPadding")
banPadding.PaddingTop = UDim.new(0, 10)
banPadding.PaddingBottom = UDim.new(0, 10)
banPadding.PaddingLeft = UDim.new(0, 12)
banPadding.PaddingRight = UDim.new(0, 12)
banPadding.Parent = banBox

local banLayout = Instance.new("UIListLayout")
banLayout.FillDirection = Enum.FillDirection.Vertical
banLayout.SortOrder = Enum.SortOrder.LayoutOrder
banLayout.Padding = UDim.new(0, 6)
banLayout.Parent = banBox

local banTitle = Instance.new("TextLabel")
banTitle.Name = "BanTitle"
banTitle.LayoutOrder = 1
banTitle.Size = UDim2.new(1, 0, 0, 0)
banTitle.AutomaticSize = Enum.AutomaticSize.Y
banTitle.BackgroundTransparency = 1
banTitle.Text = "Ban appeal"
banTitle.Font = Enum.Font.GothamBold
banTitle.TextSize = 15
banTitle.TextColor3 = COLORS.error
banTitle.TextWrapped = true
banTitle.TextXAlignment = Enum.TextXAlignment.Left
banTitle.Parent = banBox

banText = Instance.new("TextLabel")
banText.Name = "BanText"
banText.LayoutOrder = 2
banText.Size = UDim2.new(1, 0, 0, 0)
banText.AutomaticSize = Enum.AutomaticSize.Y
banText.BackgroundTransparency = 1
banText.Text = ""
banText.Font = Enum.Font.Gotham
banText.TextSize = 13
banText.TextColor3 = COLORS.text
banText.TextWrapped = true
banText.TextXAlignment = Enum.TextXAlignment.Left
banText.Parent = banBox

addDivider(4)

-- ----------------------------------------------------------------------------
-- Section 1: enter a code created by /link in Discord
-- ----------------------------------------------------------------------------

addSectionLabel("I have a code from Discord", 5)

local inputRow = Instance.new("Frame")
inputRow.Name = "InputRow"
inputRow.LayoutOrder = 6
inputRow.Size = UDim2.new(1, 0, 0, 40)
inputRow.BackgroundTransparency = 1
inputRow.Parent = panel

local codeInput = Instance.new("TextBox")
codeInput.Name = "CodeInput"
codeInput.Size = UDim2.new(1, -100, 1, 0)
codeInput.BackgroundColor3 = COLORS.panelLight
codeInput.BorderSizePixel = 0
codeInput.Text = ""
codeInput.PlaceholderText = "Enter code from /link"
codeInput.PlaceholderColor3 = COLORS.muted
codeInput.Font = Enum.Font.GothamBold
codeInput.TextSize = 16
codeInput.TextColor3 = COLORS.text
codeInput.TextXAlignment = Enum.TextXAlignment.Center
codeInput.ClearTextOnFocus = false
codeInput.TextEditable = true
addCorner(codeInput, 8)
codeInput.Parent = inputRow

local linkButton = Instance.new("TextButton")
linkButton.Name = "LinkButton"
linkButton.AnchorPoint = Vector2.new(1, 0)
linkButton.Position = UDim2.new(1, 0, 0, 0)
linkButton.Size = UDim2.new(0, 92, 1, 0)
styleButton(linkButton, "Link", COLORS.accent)
linkButton.Parent = inputRow

addHint("Run /link in Discord, then type the 8-character code here.", 7)

addDivider(8)

-- ----------------------------------------------------------------------------
-- Section 2: get a code in the game and use /verify in Discord
-- ----------------------------------------------------------------------------

addSectionLabel("Get a code for Discord", 9)

local getCodeButton = Instance.new("TextButton")
getCodeButton.Name = "GetCodeButton"
getCodeButton.LayoutOrder = 10
getCodeButton.Size = UDim2.new(1, 0, 0, 40)
styleButton(getCodeButton, "Get code", COLORS.panelLight)
getCodeButton.Parent = panel

local codeBox = Instance.new("TextBox")
codeBox.Name = "CodeBox"
codeBox.LayoutOrder = 11
codeBox.Size = UDim2.new(1, 0, 0, 48)
codeBox.BackgroundColor3 = COLORS.panelLight
codeBox.BorderSizePixel = 0
codeBox.Text = ""
codeBox.Font = Enum.Font.GothamBold
codeBox.TextSize = 26
codeBox.TextColor3 = COLORS.text
codeBox.TextXAlignment = Enum.TextXAlignment.Center
codeBox.TextEditable = false -- selectable and copyable, but cannot be changed
codeBox.ClearTextOnFocus = false
codeBox.Visible = false
addCorner(codeBox, 8)
codeBox.Parent = panel

local codeHint = addHint("", 12)
codeHint.Visible = false

local statusLabel = Instance.new("TextLabel")
statusLabel.Name = "Status"
statusLabel.LayoutOrder = 13
statusLabel.Size = UDim2.new(1, 0, 0, 0)
statusLabel.AutomaticSize = Enum.AutomaticSize.Y
statusLabel.BackgroundTransparency = 1
statusLabel.Text = ""
statusLabel.Font = Enum.Font.GothamBold
statusLabel.TextSize = 14
statusLabel.TextColor3 = COLORS.text
statusLabel.TextWrapped = true
statusLabel.TextXAlignment = Enum.TextXAlignment.Left
statusLabel.Visible = false
statusLabel.Parent = panel

addDivider(14)
addSectionLabel("Support", 15)
addHint(
	"Report bugs, report players, or appeal a ban in Discord. Open the support channel and use the Support panel.",
	16
)

-- ============================================================================
-- Behaviour
-- ============================================================================

local busy = false

local STATUS_COLORS = {
	[SUCCESS] = COLORS.success,
	[ERROR] = COLORS.error,
	[INFO] = COLORS.muted,
}

local function setStatus(message, kind)
	statusLabel.Text = message
	statusLabel.TextColor3 = STATUS_COLORS[kind] or COLORS.text
	statusLabel.Visible = true
end

local function setBusy(state)
	busy = state
	linkButton.Active = not state
	linkButton.AutoButtonColor = not state
	linkButton.Text = if state then "Linking..." else "Link"
	getCodeButton.Active = not state
	getCodeButton.AutoButtonColor = not state
	getCodeButton.Text = if state then "Working..." else "Get code"
	codeInput.TextEditable = not state
end

local function setPanelVisible(visible)
	panel.Visible = visible
	toggleButton.Text = if visible then "Close panel" else "Account Link"
	if visible then
		updatePanelScale()
	end
end

toggleButton.MouseButton1Click:Connect(function()
	setPanelVisible(not panel.Visible)
end)

closeButton.MouseButton1Click:Connect(function()
	setPanelVisible(false)
end)

--[[
	Call a RemoteFunction and always return a table with { ok, message, ... }.
	A server error or a lost connection is turned into a normal error result.
]]
local function invokeRemoteWithCode(remote, code)
	local ok, result = pcall(function()
		return remote:InvokeServer(code)
	end)

	if not ok then
		warn("[AccountLink] Remote call failed: " .. tostring(result))
		return { ok = false, message = "Could not contact the game server. Try again." }
	end
	if type(result) ~= "table" then
		return { ok = false, message = "The game server sent an unexpected response." }
	end
	return result
end

local function invokeRemoteNoArgs(remote)
	local ok, result = pcall(function()
		return remote:InvokeServer()
	end)

	if not ok then
		warn("[AccountLink] Remote call failed: " .. tostring(result))
		return { ok = false, message = "Could not contact the game server. Try again." }
	end
	if type(result) ~= "table" then
		return { ok = false, message = "The game server sent an unexpected response." }
	end
	return result
end

-- Method 1: submit the code from /link. Called by the Link button and by Enter.
local function submitEnteredCode()
  if busy then
    return
  end

	local code = string.upper(codeInput.Text)
	code = string.gsub(code, "%s", "")
	code = string.gsub(code, "%-", "")
	if #code < 4 then
		setStatus("Enter the code you received from the Discord bot.", ERROR)
		return
	end

	setBusy(true)
	setStatus("Checking your code...", INFO)

	local result = invokeRemoteWithCode(submitCodeRemote, code)

	setBusy(false)
	if result.ok then
		codeInput.Text = ""
		setStatus(tostring(result.message or "Success! Your account is linked."), SUCCESS)
	else
		setStatus(tostring(result.message or "Linking failed. Check the code and try again."), ERROR)
  end
end

linkButton.MouseButton1Click:Connect(submitEnteredCode)

-- Method 2: create a code here for /verify in Discord.
getCodeButton.MouseButton1Click:Connect(function()
	if busy then
		return
	end

	setBusy(true)
	codeBox.Visible = false
	codeHint.Visible = false
	setStatus("Requesting a code...", INFO)

	local result = invokeRemoteNoArgs(requestCodeRemote)

	setBusy(false)
	if result.ok then
		local code = tostring(result.code or "")
		local minutes = math.max(1, math.floor((tonumber(result.expiresInSeconds) or 300) / 60))

		codeBox.Text = code
		codeBox.Visible = true
		codeHint.Text = "In Discord, run  /verify " .. code .. "  within " .. tostring(minutes) .. " minutes."
		codeHint.Visible = true
		setStatus("Code created. Copy it into Discord before it expires.", SUCCESS)
	else
		setStatus(tostring(result.message or "Could not create a code. Try again."), ERROR)
	end
end)

-- Allow Enter in the text box to submit the code.
codeInput.FocusLost:Connect(function(enterPressed)
  if enterPressed then
    submitEnteredCode()
  end
end)

screenGui.Parent = playerGui

-- Ask the game server if this account is banned. When it is, show the Ban
-- appeal option and open the panel so the player sees it.
local function refreshBanStatus()
	if not getBanStatusRemote then
		return
	end
	local ok, result = pcall(function()
		return getBanStatusRemote:InvokeServer()
	end)
	if not ok or type(result) ~= "table" or result.banned ~= true then
		return
	end

	local reason = tostring(result.reason or "")
	if reason == "" then
		reason = "No reason given."
	end
	banText.Text = "Your Roblox account is banned.\nReason: "
		.. reason
		.. "\nTo appeal, link your Discord account, open Discord, and run /appeal. You must link your account first."
	banBox.Visible = true
	setPanelVisible(true)
	setStatus("Your account is banned. You can appeal in Discord with /appeal after you link your account.", ERROR)
end

task.spawn(refreshBanStatus)
