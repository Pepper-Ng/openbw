#pragma once
#include "data_loading.h"
#include <cctype>

extern "C" {
__attribute__((import_module("env"), import_name("js_read_data")))
void js_read_data(int index, void* dst, unsigned offset, unsigned n);
__attribute__((import_module("env"), import_name("js_file_size")))
unsigned js_file_size(int index);
}

namespace bwgame {
namespace data_loading {

template<bool default_little_endian = true>
struct js_file_reader {
	size_t index = 3;
	size_t file_pointer = 0;
	js_file_reader() = default;
	explicit js_file_reader(a_string filename) { open(std::move(filename)); }
	void open(a_string filename) {
		a_string low;
		for (char c : filename) low += (char)std::tolower((unsigned char)c);
		if (low == "stardat.mpq") index = 0;
		else if (low == "broodat.mpq") index = 1;
		else if (low == "patch_rt.mpq") index = 2;
		else if (low == "openbw.map" || low == "openbw.mission") index = 3;
		else error("unknown browser asset: %s", filename);
		file_pointer = 0;
	}
	void get_bytes(uint8_t* dst, size_t n) {
		if (file_pointer > size() || n > size() - file_pointer) error("browser asset read out of bounds");
		js_read_data((int)index, dst, (unsigned)file_pointer, (unsigned)n);
		file_pointer += n;
	}
	void seek(size_t offset) { file_pointer = offset; }
	size_t tell() const { return file_pointer; }
	size_t size() { return js_file_size((int)index); }
};

}
}
