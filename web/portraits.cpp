// Standalone SMK2 portrait player. Format: https://wiki.multimedia.cx/index.php/Smacker
#include "wasm_asset_reader.h"
#include <array>

namespace {
using namespace bwgame;
using namespace bwgame::data_loading;
using bytes = a_vector<uint8_t>;
using loader = data_files_loader<mpq_file<js_file_reader<>>>;
constexpr unsigned width = 60, height = 56, blocks = width * height / 16;

struct bits {
	const uint8_t* data;
	size_t size, position = 0;
	unsigned get(unsigned count = 1) {
		if (position + count > size * 8) error("Truncated SMK bitstream");
		unsigned value = 0;
		for (unsigned i = 0; i < count; ++i, ++position)
			value |= ((data[position / 8] >> (position % 8)) & 1u) << i;
		return value;
	}
};

struct tree {
	// Negative references are branches. Leaves are literals or one of three history slots.
	a_vector<std::array<int, 2>> branches;
	int root = 0;
	std::array<int, 3> history{};

	template<typename Leaf>
	int read(bits& stream, Leaf& leaf, int depth = 0) {
		if (depth > 64 || branches.size() > 65536) error("Invalid SMK tree");
		if (!stream.get()) return leaf();
		int index = (int)branches.size();
		branches.emplace_back();
		int left = read(stream, leaf, depth + 1);
		int right = read(stream, leaf, depth + 1);
		branches[index] = {left, right};
		return ~index;
	}
	int symbol(bits& stream) const {
		int n = root;
		while (n < 0) n = branches[~n][stream.get()];
		return n;
	}
	void init(bits& stream) {
		branches.clear();
		root = 0;
		if (!stream.get()) return;
		tree halves[2];
		for (auto& half : halves) {
			if (!stream.get()) continue;
			auto literal = [&]() { return (int)stream.get(8); };
			half.root = half.read(stream, literal);
			stream.get();
		}
		const unsigned markers[] = {stream.get(16), stream.get(16), stream.get(16)};
		auto word = [&]() {
			unsigned value = halves[0].symbol(stream);
			value |= halves[1].symbol(stream) << 8;
			for (int i = 0; i < 3; ++i) if (value == markers[i]) return 65536 + i;
			return (int)value;
		};
		root = read(stream, word);
		stream.get();
	}
	unsigned next(bits& stream) {
		int value = symbol(stream);
		if (value >= 65536) value = history[value - 65536];
		if (value != history[0]) history = {value, history[0], history[1]};
		return value;
	}
};

struct decoder {
	bytes clip;
	tree mask, colors, full, types;
	std::array<uint32_t, 256> palette;
	uint8_t indices[width * height];
	uint32_t rgba[width * height];
	unsigned frames = 0, frame = 0;
	size_t offset = 0;

	void start() {
		if (clip.size() < 104) error("Truncated SMK header");
		auto field = [&](unsigned n) { return value_at<uint32_t, true>(clip.data() + n); };
		if (field(0) != 0x324b4d53 || field(4) != width || field(8) != height ||
			field(16) != uint32_t(-10000) || field(20)) error("Unsupported SMK portrait");
		frames = field(12);
		if (!frames || frames > 1024) error("Invalid SMK frame count");
		offset = 104 + frames * 5;
		const unsigned length = field(52);
		if (offset > clip.size() || length > clip.size() - offset) error("Truncated SMK tables");
		bits stream{clip.data() + offset, length};
		mask.init(stream);
		colors.init(stream);
		full.init(stream);
		types.init(stream);
		offset += length;
		frame = 0;
		palette.fill(0xff000000);
		memset(indices, 0, sizeof indices);
	}
	void update_palette(size_t end) {
		const auto previous = palette;
		auto byte = [&]() {
			if (offset >= end) error("Truncated SMK palette");
			return clip[offset++];
		};
		size_t start = offset;
		unsigned length = byte() * 4;
		if (!length || length > end - start) error("Invalid SMK palette size");
		end = start + length;
		unsigned i = 0;
		while (i < 256 && offset < end) {
			unsigned tag = byte();
			if (tag & 128) i += (tag & 127) + 1;
			else if (tag & 64) {
				unsigned count = (tag & 63) + 1, source = byte();
				if (i + count > 256 || source + count > 256) error("Invalid SMK palette copy");
				while (count--) palette[i++] = previous[source++];
			} else {
				auto expand = [](unsigned n) { return (n << 2) | (n >> 4); };
				unsigned green = byte(), blue = byte();
				palette[i++] = 0xff000000 | expand(tag) | (expand(green) << 8) | (expand(blue) << 16);
			}
		}
		offset = end;
	}
	const uint32_t* next() {
		if (frame >= frames) return nullptr;
		unsigned length = value_at<uint32_t, true>(clip.data() + 104 + frame * 4) & ~3u;
		if (length > clip.size() - offset) error("Truncated SMK frame");
		const size_t end = offset + length;
		const unsigned flags = clip[104 + frames * 4 + frame++];
		if (flags & ~1u) error("Portrait audio tracks not supported");
		if (flags & 1) update_palette(end);
		bits stream{clip.data() + offset, end - offset};
		for (auto* t : {&mask, &colors, &full, &types}) t->history.fill(0);
		for (unsigned block = 0; block < blocks;) {
			const unsigned code = types.next(stream);
			const unsigned run = (code >> 2) & 63;
			const unsigned count = run < 59 ? run + 1 : 128u << (run - 59);
			for (unsigned n = 0; n < count && block < blocks; ++n, ++block) {
				const unsigned kind = code & 3;
				if (kind == 2) continue; // Keep the previous frame's indices.
				auto* dst = indices + (block / (width / 4)) * 4 * width + (block % (width / 4)) * 4;
				unsigned pair = kind == 0 ? colors.next(stream) : 0;
				unsigned pattern = kind == 0 ? mask.next(stream) : 0;
				for (unsigned y = 0; y < 4; ++y) {
					auto* row = dst + y * width;
					if (kind == 3) memset(row, code >> 8, 4);
					else if (kind == 1) {
						unsigned right = full.next(stream), left = full.next(stream);
						row[0] = left; row[1] = left >> 8; row[2] = right; row[3] = right >> 8;
					} else {
						for (int x = 0; x < 4; ++x, pattern >>= 1) row[x] = pair >> ((pattern & 1) * 8);
					}
				}
			}
		}
		offset = end;
		for (size_t i = 0; i < sizeof indices; ++i) rgba[i] = palette[indices[i]];
		return rgba;
	}
};

loader files;
decoder player;
std::array<unsigned, 228> portraits;
a_vector<a_string> names;
bytes mapping;
}

#define PORTRAIT_EXPORT(name) extern "C" __attribute__((export_name(#name)))

PORTRAIT_EXPORT(portrait_init) void portrait_init() {
	files = data_files_directory<loader>("");
	bytes units, table;
	files(units, "arr\\units.dat");
	files(table, "arr\\portdata.tbl");
	files(mapping, "arr\\portdata.dat");
	auto types = load_units_dat(units);
	for (size_t i = 0; i < portraits.size(); ++i) portraits[i] = types.vec[i].portrait;
	if (table.size() < 2 || mapping.size() % 12) error("Invalid portrait tables");
	unsigned count = value_at<uint16_t, true>(table.data());
	if (2 + count * 2 > table.size()) error("Truncated portrait names");
	names.resize(count + 1);
	for (unsigned i = 1; i <= count; ++i) {
		size_t pos = value_at<uint16_t, true>(table.data() + i * 2);
		if (pos >= table.size()) error("Invalid portrait name offset");
		while (pos < table.size() && table[pos]) names[i] += char(table[pos++]);
	}
}

PORTRAIT_EXPORT(portrait_start) unsigned portrait_start(unsigned unit, unsigned talking, unsigned variant) {
	const unsigned count = mapping.size() / 12;
	if (unit >= portraits.size() || portraits[unit] >= count || talking > 1) return 0;
	unsigned index = portraits[unit] + talking * count;
	unsigned name = value_at<uint32_t, true>(mapping.data() + index * 4);
	if (!name || name >= names.size() || variant > 9) return 0;
	a_string path = "portrait\\" + names[name] + char('0' + variant) + ".smk";
	for (auto& archive : files.mpqs) {
		if (!archive.mpq.file_exists(path)) continue;
		archive(player.clip, path);
		player.start();
		return player.frames;
	}
	return 0;
}

PORTRAIT_EXPORT(portrait_next) const uint32_t* portrait_next() {
	return player.next();
}
