-- Exercise normal startup and actual insert-mode triggers, not a manual cmp.show().
local dir = vim.fn.tempname()
vim.fn.mkdir(dir, "p")
local schema = dir .. "/schema.json"
vim.fn.writefile({ '{"type":"object","properties":{"target":{"type":"string","enum":["ai-schema"]}}}' }, schema)
local file = dir .. "/completion.yaml"
vim.fn.writefile(
	{ "# yaml-language-server: $schema=" .. vim.uri_from_fname(schema), "namespace: ai-gateway", "target: " },
	file
)

local job = vim.fn.jobstart(
	{ vim.v.progpath, "--embed", "--headless", "-i", "NONE", "-n", file },
	{ rpc = true, cwd = dir }
)
local function lua(code)
	return vim.rpcrequest(job, "nvim_exec_lua", code, {})
end
local function wait_for(description, code)
	if not vim.wait(10000, function()
		return lua(code)
	end, 20) then
		error(description .. "\n" .. lua('return vim.fn.execute("messages")'))
	end
end

local ok, err = xpcall(function()
	wait_for("Neovim did not finish startup", "return vim.v.vim_did_enter == 1")
	-- Don't require blink.cmp here: that would load a lazy plugin and mask a regression.
	assert(lua([[return package.loaded['blink.cmp'] ~= nil]]), "Blink not loaded at startup")
	vim.rpcrequest(job, "nvim_win_set_cursor", 0, { 3, 0 })
	vim.rpcrequest(job, "nvim_input", "Aai")
	wait_for(
		"First insert did not offer ai-gateway",
		[[
    for _, item in ipairs(require('blink.cmp').get_items()) do
      if item.source_id == 'buffer' and item.label == 'ai-gateway' then return require('blink.cmp').is_menu_visible() end
    end
    return false
  ]]
	)
	assert(lua([[return require('blink.cmp.fuzzy').implementation_type == 'rust']]), "Native matcher not loaded")
	vim.rpcrequest(job, "nvim_input", "<Esc>")
	wait_for("yamlls did not attach", [[return #vim.lsp.get_clients({ bufnr = 0, name = 'yamlls' }) > 0]])
	vim.rpcrequest(job, "nvim_buf_set_lines", 0, 2, 3, false, { "target: " })
	vim.rpcrequest(job, "nvim_input", "Aai")
	wait_for(
		"Expected schema and buffer items in the same menu",
		[[
    local buffer, schema = false, false
    for _, item in ipairs(require('blink.cmp').get_items()) do
      buffer = buffer or (item.source_id == 'buffer' and item.label == 'ai-gateway')
      schema = schema or (item.source_id == 'lsp' and item.label:find('ai-schema', 1, true) ~= nil)
    end
    return buffer and schema and require('blink.cmp').is_menu_visible()
  ]]
	)
	lua([[
    for i, item in ipairs(require('blink.cmp').get_items()) do
      if item.source_id == 'buffer' and item.label == 'ai-gateway' then
        require('blink.cmp.completion.list').select(i, { auto_insert = false })
        return
      end
    end
  ]])
	vim.rpcrequest(job, "nvim_input", "<Tab>")
	wait_for(
		"Tab did not insert the complete identifier",
		[[return vim.api.nvim_get_current_line() == 'target: ai-gateway']]
	)
end, debug.traceback)
vim.fn.jobstop(job)
vim.fn.jobwait({ job }, 2000)
vim.fn.delete(dir, "rf")
assert(ok, err)
print("PASS: first insert, native Blink, buffer words alongside YAML schema completions")
