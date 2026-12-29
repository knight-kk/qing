package proxy

import (
	"sort"
	"strconv"
	"strings"
)

// NormalizeFolderPath 规范化多级文件夹路径：按 "/" 拆分各段、去除首尾空白、丢弃空段后再拼接。
// 根目录返回空字符串 ""。
func NormalizeFolderPath(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	parts := strings.Split(raw, "/")
	cleaned := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			cleaned = append(cleaned, p)
		}
	}
	return strings.Join(cleaned, "/")
}

// EnsureFolderAncestors 规范化文件夹路径列表、按首次出现顺序去重，
// 并确保每个多级路径的所有祖先目录均存在且位于子目录之前。
func EnsureFolderAncestors(folders []string) []string {
	if len(folders) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(folders)*2)
	out := make([]string, 0, len(folders)*2)
	addWithAncestors := func(path string) {
		norm := NormalizeFolderPath(path)
		if norm == "" {
			return
		}
		parts := strings.Split(norm, "/")
		for i := range parts {
			anc := strings.Join(parts[:i+1], "/")
			if _, ok := seen[anc]; ok {
				continue
			}
			seen[anc] = struct{}{}
			out = append(out, anc)
		}
	}
	for _, f := range folders {
		addWithAncestors(f)
	}
	return out
}

// FolderPathIsSameOrDescendant 判断 path 是否等于 ancestor 或位于其子树下。
func FolderPathIsSameOrDescendant(path, ancestor string) bool {
	p := NormalizeFolderPath(path)
	a := NormalizeFolderPath(ancestor)
	if p == "" || a == "" {
		return false
	}
	return p == a || strings.HasPrefix(p, a+"/")
}

// RenameFolderPrefix 将处于 oldPrefix 自身或子树下的路径替换为 newPrefix 前缀。
func RenameFolderPrefix(path, oldPrefix, newPrefix string) string {
	p := NormalizeFolderPath(path)
	oldP := NormalizeFolderPath(oldPrefix)
	newP := NormalizeFolderPath(newPrefix)
	if p == "" || oldP == "" {
		return p
	}
	if p == oldP {
		return newP
	}
	if strings.HasPrefix(p, oldP+"/") {
		suffix := strings.TrimPrefix(p, oldP+"/")
		if newP == "" {
			return suffix
		}
		return newP + "/" + suffix
	}
	return p
}

// NormalizeMutexFolders 规范化互斥文件夹列表、去重，并剔除不存在于 validFolders 的失效路径。
func NormalizeMutexFolders(mutexFolders, validFolders []string) []string {
	if len(mutexFolders) == 0 || len(validFolders) == 0 {
		return []string{}
	}
	valid := make(map[string]struct{}, len(validFolders))
	for _, f := range validFolders {
		if norm := NormalizeFolderPath(f); norm != "" {
			valid[norm] = struct{}{}
		}
	}
	if len(valid) == 0 {
		return []string{}
	}
	seen := make(map[string]struct{}, len(mutexFolders))
	out := make([]string, 0, len(mutexFolders))
	for _, f := range mutexFolders {
		norm := NormalizeFolderPath(f)
		if norm == "" {
			continue
		}
		if _, ok := valid[norm]; !ok {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		out = append(out, norm)
	}
	return out
}

// EnforceMutexSlots 兜底收敛「直属子项互斥」不变量：
// 对每个互斥文件夹 M，其直属规则与直属子文件夹各自构成一个互斥槽位，任意时刻最多保留列表顺序首个活跃槽位。
// 按深度由浅到深执行，确保祖先互斥组先仲裁子文件夹槽位，再由子互斥组收敛内部规则。
func EnforceMutexSlots(mutexFolders []string, count int, getFolder func(int) string, isEnabled func(int) bool, setEnabled func(int, bool)) int {
	if len(mutexFolders) == 0 || count <= 0 || getFolder == nil || isEnabled == nil || setEnabled == nil {
		return 0
	}
	seen := make(map[string]struct{}, len(mutexFolders))
	sorted := make([]string, 0, len(mutexFolders))
	for _, raw := range mutexFolders {
		norm := NormalizeFolderPath(raw)
		if norm == "" {
			continue
		}
		if _, dup := seen[norm]; dup {
			continue
		}
		seen[norm] = struct{}{}
		sorted = append(sorted, norm)
	}
	if len(sorted) == 0 {
		return 0
	}
	sort.Slice(sorted, func(i, j int) bool {
		di := strings.Count(sorted[i], "/")
		dj := strings.Count(sorted[j], "/")
		if di != dj {
			return di < dj
		}
		return sorted[i] < sorted[j]
	})

	disabled := 0
	for _, m := range sorted {
		prefix := m + "/"
		winner := ""
		for i := 0; i < count; i++ {
			if !isEnabled(i) {
				continue
			}
			rf := NormalizeFolderPath(getFolder(i))
			slot := ""
			if rf == m {
				slot = "r:" + strconv.Itoa(i)
			} else if strings.HasPrefix(rf, prefix) {
				rest := strings.TrimPrefix(rf, prefix)
				if cut := strings.IndexByte(rest, '/'); cut >= 0 {
					rest = rest[:cut]
				}
				slot = "f:" + rest
			} else {
				continue
			}
			if winner == "" {
				winner = slot
			} else if slot != winner {
				setEnabled(i, false)
				disabled++
			}
		}
	}
	return disabled
}
