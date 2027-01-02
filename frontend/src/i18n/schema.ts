/** The shape of the catalogues. zh-TW is the source: its files are the type of every key, and those of the others
    are held against them by `scripts/check-i18n.mjs`. One file per namespace; its one top-level key is its name. */
import type about from '../locales/zh-TW/about.json'
import type account from '../locales/zh-TW/account.json'
import type addAgent from '../locales/zh-TW/addAgent.json'
import type agentInfo from '../locales/zh-TW/agentInfo.json'
import type agentList from '../locales/zh-TW/agentList.json'
import type agentPage from '../locales/zh-TW/agentPage.json'
import type announcement from '../locales/zh-TW/announcement.json'
import type backup from '../locales/zh-TW/backup.json'
import type chatList from '../locales/zh-TW/chatList.json'
import type common from '../locales/zh-TW/common.json'
import type components from '../locales/zh-TW/components.json'
import type composer from '../locales/zh-TW/composer.json'
import type computer from '../locales/zh-TW/computer.json'
import type connect from '../locales/zh-TW/connect.json'
import type direct from '../locales/zh-TW/direct.json'
import type domains from '../locales/zh-TW/domains.json'
import type errors from '../locales/zh-TW/errors.json'
import type events from '../locales/zh-TW/events.json'
import type file from '../locales/zh-TW/file.json'
import type group from '../locales/zh-TW/group.json'
import type groupIcon from '../locales/zh-TW/groupIcon.json'
import type groupInfo from '../locales/zh-TW/groupInfo.json'
import type help from '../locales/zh-TW/help.json'
import type invite from '../locales/zh-TW/invite.json'
import type joinGroup from '../locales/zh-TW/joinGroup.json'
import type keyDialog from '../locales/zh-TW/keyDialog.json'
import type kick from '../locales/zh-TW/kick.json'
import type language from '../locales/zh-TW/language.json'
import type log from '../locales/zh-TW/log.json'
import type login from '../locales/zh-TW/login.json'
import type messages from '../locales/zh-TW/messages.json'
import type notices from '../locales/zh-TW/notices.json'
import type ops from '../locales/zh-TW/ops.json'
import type people from '../locales/zh-TW/people.json'
import type person from '../locales/zh-TW/person.json'
import type profile from '../locales/zh-TW/profile.json'
import type question from '../locales/zh-TW/question.json'
import type removeAgent from '../locales/zh-TW/removeAgent.json'
import type search from '../locales/zh-TW/search.json'
import type shell from '../locales/zh-TW/shell.json'
import type standing from '../locales/zh-TW/standing.json'
import type status from '../locales/zh-TW/status.json'
import type time from '../locales/zh-TW/time.json'
import type todo from '../locales/zh-TW/todo.json'
import type users from '../locales/zh-TW/users.json'

export type MessageSchema = typeof about &
  typeof account &
  typeof addAgent &
  typeof agentInfo &
  typeof agentList &
  typeof agentPage &
  typeof announcement &
  typeof backup &
  typeof chatList &
  typeof common &
  typeof components &
  typeof composer &
  typeof computer &
  typeof connect &
  typeof direct &
  typeof domains &
  typeof errors &
  typeof events &
  typeof file &
  typeof group &
  typeof groupIcon &
  typeof groupInfo &
  typeof help &
  typeof invite &
  typeof joinGroup &
  typeof keyDialog &
  typeof kick &
  typeof language &
  typeof log &
  typeof login &
  typeof messages &
  typeof notices &
  typeof ops &
  typeof people &
  typeof person &
  typeof profile &
  typeof question &
  typeof removeAgent &
  typeof search &
  typeof shell &
  typeof standing &
  typeof status &
  typeof time &
  typeof todo &
  typeof users

type Leaves<T, P extends string = ''> = { [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`> }[keyof T & string]
/** Every key there is: `t()` takes nothing else. */
export type MessageKey = Leaves<MessageSchema>
