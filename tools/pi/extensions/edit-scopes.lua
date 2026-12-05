local request = vim.json.decode(io.read("*a"))

local functions = {
	function_declaration = true,
	generator_function_declaration = true,
	function_definition = true,
	function_item = true,
	method_declaration = true,
	method_definition = true,
}

local function scope(node, source, language)
	local kind = node:type()
	local name = node:field("name")[1]
	if name and functions[kind] then
		return vim.treesitter.get_node_text(name, source) .. "()"
	end
	if name and (kind == "class_declaration" or kind == "class_definition") then
		return vim.treesitter.get_node_text(name, source)
	end
	if name and kind == "variable_declarator" and name:type() == "identifier" then
		local value = node:field("value")[1]
		if
			value and vim.tbl_contains({ "arrow_function", "function_expression", "generator_function" }, value:type())
		then
			return vim.treesitter.get_node_text(name, source) .. "()"
		end
	end
	if language == "markdown" and kind == "section" then
		local heading = node:named_child(0)
		local title = heading and heading:field("heading_content")[1]
		return title and vim.treesitter.get_node_text(title, source)
	end
	if language == "toml" and (kind == "table" or kind == "table_array_element") then
		return "[" .. vim.treesitter.get_node_text(node:named_child(0), source) .. "]"
	end
end

local function scope_lookup(source, language)
	local ok, parser = pcall(vim.treesitter.get_string_parser, source, language)
	if not ok then
		return function() end
	end
	local root = parser:parse()[1]:root()
	if root:has_error() then
		return function() end
	end
	local lines = vim.split(source, "\n", { plain = true })
	return function(first, last)
		local start_col = #(lines[first + 1]:match("^%s*"))
		local end_col = #(lines[last + 1]:gsub("%s*$", ""))
		local node = root:named_descendant_for_range(
			first,
			first == last and math.min(start_col, end_col) or start_col,
			last,
			end_col
		)
		while node do
			local name = scope(node, source, language)
			if name and name ~= "" then
				return vim.fn.strcharpart(name, 0, 100)
			end
			node = node:parent()
		end
	end
end

local lookups = {}
local labels = {}
for i, block in ipairs(request.blocks) do
	local side = block.new and "new" or "old"
	lookups[side] = lookups[side] or scope_lookup(side == "new" and request.after or request.before, request.language)
	labels[i] = lookups[side](unpack(block[side])) or false
end
io.write(vim.json.encode(labels))
