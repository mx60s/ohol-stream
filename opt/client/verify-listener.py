"""Validate the C++ loopback patch inside the private Linux game container."""
import fcntl
import ipaddress
import pathlib
import socket
import struct
import sys

pid, port = map(int, sys.argv[1:])
assert pid > 0 and 24000 <= port < 32000
assert pathlib.Path(f'/proc/{pid}').is_dir()
with socket.create_connection(('127.0.0.1',port), timeout=1):
    pass
# Some containers do not expose socket owner IDs in procfs. Only the
# target address matters here, since this is one server per container.
for version in ('tcp','tcp6'):
    path=pathlib.Path('/proc/net') / version
    if path.exists():
        for row in path.read_text().splitlines()[1:]:
            fields=row.split()
            ip,hport=fields[1].split(':')
            if int(hport,16)==port and fields[3]=='0A':
                assert ip.upper()=='0100007F', 'native listener exposed outside loopback'
# Check for a wildcard listen by binding a separate socket to our own
# non-loopback IP on this port. This check never sends any packets.
with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as client:
    for _,name in socket.if_nameindex():
        try:
            data=fcntl.ioctl(client.fileno(),0x8915,struct.pack('256s',name.encode()[:15]))
        except OSError:
            continue  # no IPv4 assignment
        addr=socket.inet_ntoa(data[20:24])
        if not ipaddress.ip_address(addr).is_loopback:
            with socket.socket(socket.AF_INET,socket.SOCK_STREAM) as probe:
                probe.bind((addr,port))
