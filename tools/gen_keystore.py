# -*- coding: utf-8 -*-
"""生成固定的 Android 签名密钥（PKCS12），提交进仓库供 CI 复用。

为什么需要：
  Android 覆盖安装要求新旧 APK 签名一致。GitHub Actions 每次构建都在全新的 runner 上
  临时生成随机 debug.keystore，于是每个 APK 签名都不同 ->
  安装时报 INSTALL_FAILED_UPDATE_INCOMPATIBLE（签名冲突），只能先卸载再装（还会丢数据）。
  把一个固定密钥提交进仓库（私有库、仅用于 debug 签名）即可让各次构建签名一致。

用法：
  python tools/gen_keystore.py            # 已存在则跳过
  python tools/gen_keystore.py --force    # 重新生成（会让已装的旧版本装不上，慎用）
"""
import datetime
import os
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   'satfinder-signing.p12')
PASS = b'satfinder'
ALIAS = b'satfinder'


def main():
    if os.path.exists(OUT) and '--force' not in sys.argv:
        print('已存在，未覆盖:', OUT, '（需要重建请加 --force）')
        return 0

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, u'SatFinder'),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, u'SatFinder'),
        x509.NameAttribute(NameOID.COUNTRY_NAME, u'CN'),
    ])
    now = datetime.datetime.utcnow()
    cert = (x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=3650 * 3))
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.KeyUsage(
                digital_signature=True, content_commitment=False, key_encipherment=False,
                data_encipherment=False, key_agreement=False, key_cert_sign=False,
                crl_sign=False, encipher_only=False, decipher_only=False), critical=False)
            .sign(key, hashes.SHA256()))

    data = pkcs12.serialize_key_and_certificates(
        ALIAS, key, cert, None, serialization.BestAvailableEncryption(PASS))
    with open(OUT, 'wb') as f:
        f.write(data)
    print('已生成 %s (%d bytes)' % (OUT, len(data)))

    k, c, _ = pkcs12.load_key_and_certificates(data, PASS)
    print('校验通过: 私钥 %s / 证书 CN=%s / 有效期至 %s'
          % (type(k).__name__,
             c.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value,
             c.not_valid_after_utc.date()))
    return 0


if __name__ == '__main__':
    sys.exit(main())
