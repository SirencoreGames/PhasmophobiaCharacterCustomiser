"""Generate synthetic, sanitised test saves. Contains NO data from real saves:
every value is invented, and cosmetic GUIDs come from the public catalogue."""
import hashlib, os
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives import padding

T = "\t"
def field(name, typ, value):
    return f'\t"{name}" : {{\r\n\t\t"__type" : "{typ}",\r\n\t\t"value" : {value}\r\n\t}}'

def item(low, high, guid, mat):
    return (f'{{\r\n\t\t\t\t"low" : {low},\r\n\t\t\t\t"high" : {high}\r\n\t\t\t}}:{{\r\n'
            f'\t\t\t\t"guid" : {{\r\n\t\t\t\t\t"value" : "{guid}"\r\n\t\t\t\t}},\r\n'
            f'\t\t\t\t"materialOption" : {mat}\r\n\t\t\t}}')

outfit = [  # (low, high, guid, material) — a plausible Female 5 outfit
    (1, 0, "fd72acb7-ae70-415a-898b-af13a09d4c27", 0),
    (4, 0, "747cc876-7d54-4e6b-bedb-e21575ff97ba", 1),
    (8, 0, "30f79932-b160-4ce5-afa1-b7233b02d435", 2),
    (16, 0, "30f79932-b160-4ce5-afa1-b7233b02d435", 2),
    (134217728, 0, "d305c563-7d12-4fea-8f52-db1d3434791e", 0),
    (268435456, 0, "e6843750-eda4-4146-b60f-218e862a4688", 0),
    (-2147483648, 0, "811a9257-ed4b-4e87-aa34-1faa53d11e43", 3),
    (0, 1, "c6c3a29a-8c9c-4127-9543-7475c6603fc4", 0),
    (0, 2, "e0f3e4f1-0000-4000-8000-000000000002", 0),  # deliberately unknown GUID: must be preserved
    (0, 4, "9947a9aa-5a35-49c5-b998-e830c7e683ef", 0),
]
owned = ["30f79932-b160-4ce5-afa1-b7233b02d435", "d305c563-7d12-4fea-8f52-db1d3434791e",
         "e6843750-eda4-4146-b60f-218e862a4688", "6215e471-51df-463f-afe7-c8a27685128d"]

parts = [
    field("SaveVersion", "int", "3"),
    field("PlayersMoney", "int", "1234"),
    field("playedMaps", "System.Collections.Generic.Dictionary`2[[System.Int32, mscorlib],[System.Int32, mscorlib]],mscorlib", "{0:5,3:2}"),
    field("recentPlayerNames", "System.Collections.Generic.List`1[[System.String, mscorlib]],mscorlib", '[\r\n\t\t\t"Example Player"\r\n\t\t]'),
    field("CardThemeIndex", "int", "7"),
    '\t"LocalPlayerOutfit" : {\r\n\t\t"__type" : "PlayerOutfit,Assembly-CSharp",\r\n\t\t"value" : {\r\n\t\t"Items" : {'
    + ",".join(item(*i) for i in outfit)
    + '\r\n\t\t},\r\n\t\t"legacyColour" : 0,\r\n\t\t"legacyBackground" : 0,\r\n\t\t"legacyAccent" : 0\r\n\t}\r\n\t}',
    '\t"PlayerWardrobe" : {\r\n\t\t"__type" : "PlayerWardrobe,Assembly-CSharp",\r\n\t\t"value" : {\r\n\t\t"OwnedItems" : [\r\n'
    + ",".join(f'\t\t\t{{\r\n\t\t\t\t"value" : "{g}"\r\n\t\t\t}}' for g in owned) + '\r\n\t\t]\r\n\t}\r\n\t}',
    field("ghostKills", "System.Collections.Generic.Dictionary`2[[System.String, mscorlib],[System.Int32, mscorlib]],mscorlib", '{"Spirit":1}'),
]
text = "{\r\n" + ",\r\n".join(parts) + "\r\n}"
here = os.path.dirname(os.path.abspath(__file__))
plain = text.encode()
open(os.path.join(here, "fixtures", "synthetic_save.plain.txt"), "wb").write(plain)

iv = bytes(range(16))  # fixed IV so the fixture is reproducible
key = hashlib.pbkdf2_hmac("sha1", b"t36gref9u84y7f43g", iv, 100, 16)
p = padding.PKCS7(128).padder(); data = p.update(plain) + p.finalize()
e = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
open(os.path.join(here, "fixtures", "synthetic_save.encrypted.txt"), "wb").write(iv + e.update(data) + e.finalize())
print("fixtures written:", len(plain), "bytes")
