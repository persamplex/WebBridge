import sys,ctypes as C,struct,zlib
x=C.CDLL('libX11.so.6')
def f(name,rest,*args):
 fn=getattr(x,name);fn.restype=rest;fn.argtypes=args;return fn
D=f('XOpenDisplay',C.c_void_p,C.c_char_p)(None)
assert D
W=f('XDefaultRootWindow',C.c_ulong,C.c_void_p)(D)
ix,iy,w,h=300,0,1400,800
im=f('XGetImage',C.c_void_p,C.c_void_p,C.c_ulong,C.c_int,C.c_int,C.c_uint,C.c_uint,C.c_ulong,C.c_int)(D,W,ix,iy,w,h,~0,2)
assert im
get=f('XGetPixel',C.c_ulong,C.c_void_p,C.c_int,C.c_int)
scale=2; raw=bytearray()
for y in range(0,h,scale):
 raw.append(0)
 for j in range(0,w,scale):
  v=get(im,j,y);raw.extend(((v>>16)&255,(v>>8)&255,v&255))
def chunk(name,data):return struct.pack('>I',len(data))+name+data+struct.pack('>I',zlib.crc32(name+data)&0xffffffff)
with open(sys.argv[1],'wb') as out:
 out.write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>2I5B',w//scale,h//scale,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw,8))+chunk(b'IEND',b''))
