from pathlib import Path
import subprocess
import unittest


SCRIPT = Path(__file__).with_name('apply.sh')
MOCK = '''
orb() {
  print -ru2 -- "$*"
  case "$1 $2" in
    'start '|'config set') return 0 ;;
    'config get')
      if [[ $3 == cpu && $mode == changed ]]; then
        print 4
      elif [[ $mode == failed || $mode == empty ]]; then
        local -a keys=( ${(k)ORB_CONFIG} )
        if [[ $3 == $keys[-1] ]]; then
          [[ $mode == empty ]] && return 0
          print 0
          return 1
        fi
        print 0
      else
        print -r -- "$ORB_CONFIG[$3]"
      fi ;;
    *) return 2 ;;
  esac
}
mode=$1
source "$2"
'''


class OrbStackTest(unittest.TestCase):
    def apply(self, mode):
        result = subprocess.run(['zsh', '-f', '-c', MOCK, 'test', mode, SCRIPT],
                                capture_output=True, text=True, timeout=5)
        calls = result.stderr.splitlines()
        self.assertEqual(calls[0], 'start')
        self.assertEqual(len([c for c in calls if c.startswith('config get ')]), 8)
        return result, [c for c in calls if c.startswith('config set ')]

    def test_unchanged(self):
        result, writes = self.apply('unchanged')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(writes, [])

    def test_one_difference(self):
        result, writes = self.apply('changed')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(writes, ['config set cpu 6'])

    def test_failed_read_prevents_all_writes(self):
        for mode in ('failed', 'empty'):
            with self.subTest(mode=mode):
                result, writes = self.apply(mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('Failed to read OrbStack setting:', result.stderr)
                self.assertEqual(writes, [])


if __name__ == '__main__':
    unittest.main()
